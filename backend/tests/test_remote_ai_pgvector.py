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

            self.client.delete("/api/models/RF-203", headers=self.auth_headers)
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
