"""Tests for remote AI worker offloading (HF Space) and persistent pgvector RAG store."""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

_TMP_DIR = tempfile.TemporaryDirectory()
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'test_rag_pg.db'}"
os.environ["STORAGE_DIR"] = str(Path(_TMP_DIR.name) / "storage")
os.environ["VECTOR_STORE"] = "pgvector"
os.environ["WARMUP_AI_ON_BOOT"] = "false"
os.environ["EMBED_ON_UPLOAD"] = "true"
os.environ["CLOUDINARY_URL"] = ""
os.environ["CLOUDINARY_CLOUD_NAME"] = ""
os.environ["CLOUDINARY_API_KEY"] = ""
os.environ["CLOUDINARY_API_SECRET"] = ""
os.environ["AI_WORKER_URL"] = "https://mock-worker.hf.space"
os.environ["HF_TOKEN"] = "hf_test_secret"
os.environ["AI_WORKER_API_KEY"] = "worker_secret_123"
os.environ["BOOTSTRAP_DEFAULT_PASSWORD"] = "TestOwner@2026"

ROOT_DIR = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT_DIR / "backend"))

from fastapi.testclient import TestClient  # noqa: E402

from app import ai, rag  # noqa: E402
from app.db import RagParentDoc, RagVector, SessionLocal, _normalize_database_url  # noqa: E402
from app.main import app  # noqa: E402


def _make_png_bytes(color: tuple[int, int, int]) -> bytes:
    im = Image.new("RGB", (128, 128), color=color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _unit_vec(dim: int, hot_idx: int) -> list[float]:
    v = [0.0] * dim
    v[hot_idx % dim] = 1.0
    return v


class _FakeResp:
    def __init__(self, payload: dict):
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return self._payload


class RemoteAiAndPgvectorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._ctx = TestClient(app)
        cls.client = cls._ctx.__enter__()
        cls.captured_calls: list[dict] = []

        def fake_post(url, files=None, data=None, headers=None, timeout=None):
            cls.captured_calls.append({"url": url, "headers": dict(headers or {}), "data": data})
            if url.endswith("/embed/dinov2"):
                n = len(files or [])
                return _FakeResp({"vectors": [_unit_vec(384, 5) for _ in range(n)], "dim": 384})
            if url.endswith("/embed/openclip"):
                n_imgs = len(files or [])
                texts = json.loads((data or {}).get("texts_json") or "[]")
                return _FakeResp(
                    {
                        "image_vectors": [_unit_vec(512, 7) for _ in range(n_imgs)],
                        "text_vectors": [_unit_vec(512, 7) for _ in texts],
                        "dim": 512,
                    }
                )
            raise AssertionError(f"Unexpected worker URL: {url}")

        cls._patcher = patch.object(ai._get_http_session(), "post", side_effect=fake_post)
        cls._patcher.start()

        res = cls.client.post("/api/auth/login", json={"username": "afzal", "password": "TestOwner@2026"})
        assert res.status_code == 200, res.text
        token = res.json()["access_token"]
        cls.auth_headers = {"Authorization": f"Bearer {token}", "X-Requested-With": "fetch"}

    @classmethod
    def tearDownClass(cls) -> None:
        cls._patcher.stop()
        cls._ctx.__exit__(None, None, None)

    def test_remote_worker_headers_and_pgvector_lifecycle(self) -> None:
        # 1. Create a model -> auto-embeds DINOv2 & indexes visual+dinov2 into pgvector
        img_bytes = _make_png_bytes((180, 40, 40))
        res = self.client.post(
            "/api/models",
            headers=self.auth_headers,
            data={"model_no": "PG-101", "name": "Red Zardozi Horse", "category": "Zardozi", "maker": "Anita"},
            files=[("photos", ("horse.png", img_bytes, "image/png"))],
        )
        self.assertEqual(res.status_code, 201, res.text)
        body = res.json()["model"]
        self.assertTrue(body["photos"][0]["embedded"])
        self.assertIn("dinov2:", body["photos"][0]["embedding_engine"])

        # Verify worker received Bearer HF_TOKEN + X-Worker-Key
        self.assertTrue(len(self.captured_calls) >= 2)
        for call in self.captured_calls:
            self.assertEqual(call["headers"].get("Authorization"), "Bearer hf_test_secret")
            self.assertEqual(call["headers"].get("X-Worker-Key"), "worker_secret_123")

        # 2. Check /api/rag/status reports pgvector & remote worker active
        status = self.client.get("/api/rag/status", headers=self.auth_headers)
        self.assertEqual(status.status_code, 200, status.text)
        sdata = status.json()
        self.assertEqual(sdata["vector_store"], "pgvector")
        self.assertTrue(sdata["remote_ai_worker_enabled"])
        self.assertGreaterEqual(sdata["pgvector"]["visual_vectors"], 1)
        self.assertGreaterEqual(sdata["pgvector"]["dinov2_vectors"], 1)
        self.assertEqual(sdata["chroma"]["visual_vectors"], sdata["pgvector"]["visual_vectors"])

        # 3. Search via /api/rag/search (even when frontend passes vector_store="chroma")
        search = self.client.post(
            "/api/rag/search",
            headers=self.auth_headers,
            data={"vector_store": "chroma", "mode": "hybrid", "query": "red zardozi"},
            files={"file": ("query.png", img_bytes, "image/png")},
        )
        self.assertEqual(search.status_code, 200, search.text)
        sr = search.json()
        self.assertEqual(sr["vector_store"], "pgvector")
        self.assertGreaterEqual(len(sr["results"]), 1)
        self.assertEqual(sr["results"][0]["model"]["model_no"], "PG-101")
        self.assertGreater(sr["results"][0]["dinov2_score"], 0.9)
        self.assertGreater(sr["results"][0]["openclip_score"], 0.9)

        # 4. Delete model -> pgvector rows & parent doc cleaned up
        delete_res = self.client.delete("/api/models/PG-101", headers=self.auth_headers)
        self.assertEqual(delete_res.status_code, 200, delete_res.text)
        db = SessionLocal()
        try:
            self.assertEqual(db.query(RagParentDoc).filter(RagParentDoc.doc_id == "PG-101").count(), 0)
            self.assertEqual(db.query(RagVector).filter(RagVector.doc_id == "PG-101").count(), 0)
        finally:
            db.close()

    def test_render_free_lightweight_mode_without_worker(self) -> None:
        with (
            patch.dict(os.environ, {"AI_WORKER_URL": "", "GEMINI_API_KEY": ""}),
            patch.object(ai, "has_local_vision", return_value=False),
            patch.object(rag, "_openclip_available", return_value=False),
        ):
            status = self.client.get("/api/rag/status", headers=self.auth_headers)
            self.assertEqual(status.status_code, 200, status.text)
            sdata = status.json()
            self.assertEqual(sdata["vector_store"], "pgvector")
            self.assertFalse(sdata["server_vision_available"])
            self.assertFalse(sdata["remote_ai_worker_enabled"])

            img_bytes = _make_png_bytes((20, 120, 180))
            res = self.client.post(
                "/api/models",
                headers=self.auth_headers,
                data={"model_no": "RF-202", "name": "Blue Mirror Dupatta", "category": "Mirror work", "maker": "Meena"},
                files=[("photos", ("dupatta.png", img_bytes, "image/png"))],
            )
            self.assertEqual(res.status_code, 201, res.text)

            search = self.client.post(
                "/api/rag/search",
                headers=self.auth_headers,
                data={"vector_store": "chroma", "mode": "hybrid", "query": "blue mirror"},
            )
            self.assertEqual(search.status_code, 200, search.text)
            hits = search.json()["results"]
            self.assertTrue(any(h["model"]["model_no"] == "RF-202" for h in hits))

            # Verify missing-dinov2 detects RF-202 and upsert-dinov2 indexes it into pgvector
            miss = self.client.get("/api/rag/missing-dinov2", headers=self.auth_headers)
            self.assertEqual(miss.status_code, 200, miss.text)
            rf_missing = [m for m in miss.json()["missing"] if m["model_no"] == "RF-202"]
            self.assertTrue(rf_missing, miss.json())

            up = self.client.post(
                "/api/rag/upsert-dinov2",
                headers=self.auth_headers,
                json={
                    "items": [
                        {
                            "model_no": "RF-202",
                            "photo_id": rf_missing[0]["photo_id"],
                            "vector": _unit_vec(384, 9),
                        }
                    ]
                },
            )
            self.assertEqual(up.status_code, 200, up.text)
            self.assertEqual(up.json()["upserted"], 1)

            dino_search = self.client.post(
                "/api/rag/search",
                headers=self.auth_headers,
                data={
                    "vector_store": "chroma",
                    "mode": "hybrid",
                    "dinov2_vecs_json": json.dumps([_unit_vec(384, 9)]),
                },
            )
            self.assertEqual(dino_search.status_code, 200, dino_search.text)
            dhits = dino_search.json()["results"]
            self.assertTrue(any(h["model"]["model_no"] == "RF-202" and h["dinov2_score"] > 0.9 for h in dhits))

            # Also verify POST /api/models with client dinov2_vecs_json indexes immediately
            res2 = self.client.post(
                "/api/models",
                headers=self.auth_headers,
                data={
                    "model_no": "RF-203",
                    "name": "Client Embedded Zardozi",
                    "dinov2_vecs_json": json.dumps([_unit_vec(384, 15)]),
                },
                files=[("photos", ("z.png", _make_png_bytes((200, 180, 40)), "image/png"))],
            )
            self.assertEqual(res2.status_code, 201, res2.text)
            self.assertEqual(res2.json()["model"]["photos"][0]["embedding_engine"], "dinov2:client-browser")

            dino_search2 = self.client.post(
                "/api/rag/search",
                headers=self.auth_headers,
                data={"vector_store": "chroma", "mode": "hybrid", "dinov2_vecs_json": json.dumps([_unit_vec(384, 15)])},
            )
            self.assertEqual(dino_search2.status_code, 200, dino_search2.text)
            self.assertEqual(dino_search2.json()["results"][0]["model"]["model_no"], "RF-203")

            # Verify PATCH /api/models/{model_no} edits fields & model_no, and DELETE photo works
            patch_res = self.client.patch(
                "/api/models/RF-203",
                headers=self.auth_headers,
                json={"model_no": "RF-203B", "name": "Renamed Zardozi", "cost": 2450, "maker": "Karan"},
            )
            self.assertEqual(patch_res.status_code, 200, patch_res.text)
            patched_model = patch_res.json()["model"]
            self.assertEqual(patched_model["model_no"], "RF-203B")
            self.assertEqual(patched_model["name"], "Renamed Zardozi")
            self.assertEqual(patched_model["cost"], 2450)
            photo_id = patched_model["photos"][0]["id"]
            del_ph = self.client.delete(f"/api/models/RF-203B/photos/{photo_id}", headers=self.auth_headers)
            self.assertEqual(del_ph.status_code, 200, del_ph.text)
            self.assertEqual(len(del_ph.json()["model"]["photos"]), 0)

            self.client.delete("/api/models/RF-203B", headers=self.auth_headers)
            del_res = self.client.delete("/api/models/RF-202", headers=self.auth_headers)
            self.assertEqual(del_res.status_code, 200, del_res.text)

    def test_database_url_normalization_for_sqlalchemy21(self) -> None:
        self.assertEqual(
            _normalize_database_url("postgresql://user:pw@host:5432/postgres"),
            "postgresql+psycopg2://user:pw@host:5432/postgres",
        )
        self.assertEqual(
            _normalize_database_url("postgres://user:pw@host:5432/postgres"),
            "postgresql+psycopg2://user:pw@host:5432/postgres",
        )
        self.assertEqual(
            _normalize_database_url("postgresql+psycopg2://user:pw@host:5432/postgres"),
            "postgresql+psycopg2://user:pw@host:5432/postgres",
        )

    def test_ai_worker_auth_and_health_module(self) -> None:
        import importlib.util

        spec = importlib.util.spec_from_file_location("ai_worker_app", ROOT_DIR / "ai-worker" / "app.py")
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        os.environ["WORKER_API_KEY"] = "secret-xyz"
        os.environ["WARMUP_ON_BOOT"] = "false"
        spec.loader.exec_module(mod)

        with TestClient(mod.app) as wclient:
            h = wclient.get("/health")
            self.assertEqual(h.status_code, 200)
            self.assertTrue(h.json()["worker_key_protected"])

            unauth = wclient.post("/embed/openclip", data={"texts_json": '["silk"]'})
            self.assertEqual(unauth.status_code, 401)

    def test_incremental_index_job_skips_indexed_and_indexes_missing(self) -> None:
        import time

        img_bytes = _make_png_bytes((210, 120, 60))
        # Model 1 already has AI metadata
        m1 = self.client.post(
            "/api/models",
            headers=self.auth_headers,
            data={
                "model_no": "IDX-101",
                "name": "Pre-indexed Peacock",
                "ai_metadata_json": json.dumps({"name": "Pre-indexed Peacock", "category": "Zardozi"}),
            },
            files=[("photos", ("p1.png", img_bytes, "image/png"))],
        )
        self.assertEqual(m1.status_code, 201, m1.text)
        # Model 2 has NO AI metadata yet
        m2 = self.client.post(
            "/api/models",
            headers=self.auth_headers,
            data={"model_no": "IDX-102", "name": "Missing Meta Horse"},
            files=[("photos", ("p2.png", img_bytes, "image/png"))],
        )
        self.assertEqual(m2.status_code, 201, m2.text)

        extracted_calls: list[bytes] = []

        def fake_extract(raw_bytes: bytes, provider: str | None = None):
            extracted_calls.append(raw_bytes)
            return {"name": "Extracted Horse", "category": "Zardozi", "motifs": ["horse"]}

        class _FakeEmb:
            def embed_documents(self, texts):
                return [_unit_vec(768, 3) for _ in texts]

            def embed_query(self, text):
                return _unit_vec(768, 3)

        try:
            with (
                patch.dict(os.environ, {"AI_WORKER_URL": "", "GEMINI_API_KEY": "fake-key"}),
                patch.object(ai, "has_local_vision", return_value=False),
                patch.object(rag, "_openclip_available", return_value=False),
                patch.object(rag, "extract_image_metadata", side_effect=fake_extract),
                patch.object(rag, "_build_gemini_embeddings", return_value=_FakeEmb()),
            ):
                start_res = self.client.post(
                    "/api/rag/index-job",
                    headers=self.auth_headers,
                    json={"vector_store": "chroma", "extract_metadata": True, "only_missing_metadata": True, "reindex_dinov2": True},
                )
                self.assertEqual(start_res.status_code, 200, start_res.text)

                job = start_res.json()["job"]
                deadline = time.time() + 10
                while job.get("running") and time.time() < deadline:
                    time.sleep(0.05)
                    job = self.client.get("/api/rag/index-job", headers=self.auth_headers).json()["job"]

                self.assertFalse(job["running"])
                self.assertEqual(job["phase"], "done")
                self.assertEqual(job["errors"], [])
                self.assertEqual(job["extracted"], 1)
                self.assertEqual(len(extracted_calls), 1)
        finally:
            self.client.delete("/api/models/IDX-101", headers=self.auth_headers)
            self.client.delete("/api/models/IDX-102", headers=self.auth_headers)

    def test_unindexed_dinov2_model_rescued_by_expanded_rerank_pool(self) -> None:
        img_bytes = _make_png_bytes((40, 140, 210))
        other_bytes = _make_png_bytes((150, 90, 90))
        created_nos: list[str] = []
        try:
            class _FakeEmb:
                def embed_documents(self, texts):
                    return [_unit_vec(768, 2 if "bird" in t.lower() else 9) for t in texts]

                def embed_query(self, text):
                    return _unit_vec(768, 2)

            def fake_rerank(storage_root, candidates, **kwargs):
                out = {}
                for c in candidates:
                    mno = c["model_no"]
                    if mno == "EXACT-BIRD":
                        out[mno] = {"llm_score": 0.97, "reason": "Exact blue bird with pink flowers"}
                    else:
                        out[mno] = {"llm_score": 0.45, "reason": "Different motif"}
                return out, None

            with (
                patch.dict(os.environ, {"AI_WORKER_URL": "", "GEMINI_API_KEY": "fake-key"}),
                patch.object(ai, "has_local_vision", return_value=False),
                patch.object(rag, "_openclip_available", return_value=False),
                patch.object(rag, "_build_gemini_embeddings", return_value=_FakeEmb()),
                patch.object(rag, "extract_image_metadata", return_value={"subject": "blue bird", "motifs": ["blue bird", "pink flowers"], "colors": ["blue", "pink"]}),
                patch.object(rag, "_rerank_hits_with_llm", side_effect=fake_rerank),
            ):
                # Create 20 distractor models that DO have DINOv2 vectors (so min_meta_coverage=20 is satisfied)
                for idx in range(20):
                    mno = f"DIST-{idx:02d}"
                    created_nos.append(mno)
                    r = self.client.post(
                        "/api/models",
                        headers=self.auth_headers,
                        data={
                            "model_no": mno,
                            "name": f"Distractor {idx}",
                            "ai_metadata_json": json.dumps({"name": f"Distractor {idx}", "motifs": ["plain"]}),
                            "dinov2_vecs_json": json.dumps([_unit_vec(384, 3)]),
                        },
                        files=[("photos", (f"d{idx}.png", other_bytes, "image/png"))],
                    )
                    self.assertEqual(r.status_code, 201, r.text)

                # Create 1 exact target model WITHOUT any DINOv2 vector (only metadata)
                target_no = "EXACT-BIRD"
                created_nos.append(target_no)
                rt = self.client.post(
                    "/api/models",
                    headers=self.auth_headers,
                    data={
                        "model_no": target_no,
                        "name": "Blue Bird Pink Flowers Patch",
                        "ai_metadata_json": json.dumps(
                            {
                                "name": "Blue Bird Pink Flowers Patch",
                                "subject": "blue bird",
                                "motifs": ["blue bird", "pink flowers", "green leaves"],
                                "colors": ["blue", "pink", "green"],
                            }
                        ),
                    },
                    files=[("photos", ("bird.png", img_bytes, "image/png"))],
                )
                self.assertEqual(rt.status_code, 201, rt.text)

                res = self.client.post(
                    "/api/rag/search",
                    headers=self.auth_headers,
                    data={
                        "vector_store": "pgvector",
                        "mode": "hybrid",
                        "preset": "balanced",
                        "rerank": "true",
                        "top_k": "12",
                        "dinov2_vecs_json": json.dumps([_unit_vec(384, 3)]),
                    },
                    files={"file": ("crop.png", img_bytes, "image/png")},
                )
                self.assertEqual(res.status_code, 200, res.text)
                hits = res.json()["results"]
                self.assertTrue(hits)
                self.assertEqual(hits[0]["model"]["model_no"], target_no)
                self.assertGreaterEqual(hits[0]["match_pct"], 95.0)
        finally:
            for mno in created_nos:
                self.client.delete(f"/api/models/{mno}", headers=self.auth_headers)


