"""One-time idempotent migration from local SQLite + Chroma + docstore.json to Supabase PostgreSQL."""
from __future__ import annotations

import json
import os
import sqlite3
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BACKEND_DIR))

TARGET_URL = os.getenv("TARGET_DATABASE_URL", "").strip()
if not TARGET_URL:
    raise SystemExit("Set TARGET_DATABASE_URL to your Supabase postgresql+psycopg2://... URI")

# Point app.db at TARGET_URL before importing it.
os.environ["DATABASE_URL"] = TARGET_URL

from app.db import IS_POSTGRES, VECTOR_DIM, Model, Photo, RagParentDoc, RagVector, SessionLocal, Vector, init_db  # noqa: E402


def main() -> None:
    if not IS_POSTGRES:
        raise SystemExit("TARGET_DATABASE_URL must point to PostgreSQL/Supabase")

    sqlite_path = BACKEND_DIR / "yindu.db"
    if not sqlite_path.is_file():
        raise SystemExit(f"Missing {sqlite_path}")

    init_db()

    sconn = sqlite3.connect(sqlite_path)
    sconn.row_factory = sqlite3.Row
    db = SessionLocal()

    try:
        # 1. Migrate Models
        s_models = sconn.execute("SELECT * FROM models ORDER BY id ASC").fetchall()
        existing_models = {m.model_no: m for m in db.query(Model).all()}
        sqlite_mid_to_pg_model: dict[int, Model] = {}
        models_added = 0

        for row in s_models:
            mno = row["model_no"]
            pg_m = existing_models.get(mno)
            if pg_m is None:
                pg_m = Model(
                    model_no=mno,
                    name=row["name"],
                    category=row["category"] or "",
                    maker=row["maker"] or "",
                    material=row["material"] or "",
                    cost=float(row["cost"] or 0),
                    description=row["description"] or "",
                    ai_metadata_json=row["ai_metadata_json"] or "",
                    qr_id=row["qr_id"],
                )
                db.add(pg_m)
                db.flush()
                existing_models[mno] = pg_m
                models_added += 1
            elif not (pg_m.ai_metadata_json or "").strip() and (row["ai_metadata_json"] or "").strip():
                pg_m.ai_metadata_json = row["ai_metadata_json"]
            sqlite_mid_to_pg_model[int(row["id"])] = pg_m
        db.commit()

        # 2. Migrate Photos
        s_photos = sconn.execute("SELECT * FROM photos ORDER BY id ASC").fetchall()
        existing_photos = {
            (p.model_id, p.storage_path): p for p in db.query(Photo).all()
        }
        sqlite_pid_to_pg_pid: dict[int, int] = {}
        photos_added = 0

        for row in s_photos:
            pg_m = sqlite_mid_to_pg_model.get(int(row["model_id"]))
            if pg_m is None:
                continue
            spath = row["storage_path"]
            pg_p = existing_photos.get((pg_m.id, spath))
            if pg_p is None:
                vec_list = None
                emb_json = row["embedding_json"] or ""
                if emb_json:
                    try:
                        parsed = json.loads(emb_json)
                        if isinstance(parsed, list) and len(parsed) == VECTOR_DIM:
                            vec_list = [float(x) for x in parsed]
                    except Exception:
                        vec_list = None
                kwargs = dict(
                    model_id=pg_m.id,
                    storage_path=spath,
                    thumb_path=row["thumb_path"] or "",
                    cloudinary_public_id=row["cloudinary_public_id"] or "",
                    image_sha256=row["image_sha256"] or "",
                    embedding_json=emb_json,
                    embedding_engine=row["embedding_engine"] or "",
                )
                if Vector is not None and vec_list is not None:
                    kwargs["embedding"] = vec_list
                pg_p = Photo(**kwargs)
                db.add(pg_p)
                db.flush()
                existing_photos[(pg_m.id, spath)] = pg_p
                photos_added += 1
            sqlite_pid_to_pg_pid[int(row["id"])] = pg_p.id
        db.commit()

        # 3. Migrate RagParentDoc from storage/docstore.json
        docstore_path = BACKEND_DIR / "storage" / "docstore.json"
        docs_added = 0
        if docstore_path.is_file():
            raw_docs = json.loads(docstore_path.read_text(encoding="utf-8"))
            existing_docs = {d.doc_id: d for d in db.query(RagParentDoc).all()}
            for doc_id, payload in raw_docs.items():
                if doc_id in existing_docs:
                    continue
                db.add(
                    RagParentDoc(
                        doc_id=doc_id,
                        page_content=str(payload.get("page_content") or ""),
                        metadata_json=json.dumps(payload.get("metadata") or {}, ensure_ascii=False),
                    )
                )
                docs_added += 1
            db.commit()

        # 4. Migrate RagVector from storage/chroma/{visual,dinov2,metadata}
        chroma_root = BACKEND_DIR / "storage" / "chroma"
        vectors_added = {}
        if chroma_root.is_dir():
            import chromadb

            for kind in ("visual", "dinov2", "metadata"):
                kind_dir = chroma_root / kind
                if not kind_dir.is_dir():
                    continue
                if db.query(RagVector.id).filter(RagVector.kind == kind).first() is not None:
                    vectors_added[kind] = "already_populated"
                    continue
                client = chromadb.PersistentClient(path=str(kind_dir))
                try:
                    col = client.get_collection(f"yindu_{kind}")
                except Exception:
                    continue
                got = col.get(include=["embeddings", "metadatas", "documents"])
                embs = got.get("embeddings")
                metas = got.get("metadatas") or []
                docs = got.get("documents") or []
                if embs is None or len(embs) == 0:
                    vectors_added[kind] = 0
                    continue
                added = 0
                for idx in range(len(embs)):
                    meta = metas[idx] or {}
                    doc_id = str(meta.get("doc_id") or "").strip()
                    if not doc_id:
                        continue
                    vec = [round(float(x), 6) for x in embs[idx]]
                    raw_pid = meta.get("photo_id")
                    mapped_pid = sqlite_pid_to_pg_pid.get(int(raw_pid)) if raw_pid is not None else None
                    db.add(
                        RagVector(
                            kind=kind,
                            doc_id=doc_id,
                            photo_id=mapped_pid,
                            storage_path=str(meta.get("storage_path") or ""),
                            thumb_path=str(meta.get("thumb_path") or ""),
                            child_kind=str(meta.get("kind") or kind),
                            category=str(meta.get("category") or ""),
                            ai_category=str(meta.get("ai_category") or ""),
                            content=str(docs[idx] or "") if idx < len(docs) else "",
                            embedding_json=json.dumps(vec),
                            dim=len(vec),
                        )
                    )
                    added += 1
                    if added % 200 == 0:
                        db.commit()
                db.commit()
                vectors_added[kind] = added

        print(
            json.dumps(
                {
                    "models_added": models_added,
                    "total_models_pg": db.query(Model).count(),
                    "photos_added": photos_added,
                    "total_photos_pg": db.query(Photo).count(),
                    "parent_docs_added": docs_added,
                    "rag_vectors_added": vectors_added,
                },
                indent=2,
            )
        )
    finally:
        sconn.close()
        db.close()


if __name__ == "__main__":
    main()
