"""Migrate existing local model photos to Cloudinary and keep DB + vector metadata mapped to each model.

Usage (from backend/):
  python migrate_to_cloudinary.py --dry-run
  python migrate_to_cloudinary.py
  python migrate_to_cloudinary.py --model-no 1000 --delete-local
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import os
from pathlib import Path

from app.db import Model, Photo, SessionLocal, init_db
from app.storage import (
    is_cloudinary_enabled,
    prepare_image_bytes,
    save_photo_assets,
    storage_info,
)

BACKEND_DIR = Path(__file__).resolve().parent


def _resolve_storage_root() -> Path:
    raw = os.getenv("STORAGE_DIR", "storage")
    p = Path(raw).expanduser()
    if not p.is_absolute():
        p = (BACKEND_DIR / p).resolve()
    return p


def _update_chroma_metadata(storage_root: Path, updates_by_photo_id: dict[int, tuple[str, str]]) -> dict[str, int]:
    """Update storage_path & thumb_path in ChromaDB collections without recomputing embeddings."""
    if not updates_by_photo_id:
        return {}
    try:
        import chromadb
    except Exception:
        return {}

    chroma_root = Path(os.getenv("CHROMA_DIR", str(storage_root / "chroma")))
    if not chroma_root.is_absolute():
        chroma_root = (BACKEND_DIR / chroma_root).resolve()

    counts: dict[str, int] = {}
    for kind in ("visual", "dinov2"):
        kdir = chroma_root / kind
        if not kdir.exists():
            continue
        try:
            client = chromadb.PersistentClient(path=str(kdir))
            col = client.get_collection(f"yindu_{kind}")
            res = col.get(include=["metadatas"])
            ids = res.get("ids") or []
            metas = res.get("metadatas") or []
            upd_ids: list[str] = []
            upd_metas: list[dict] = []
            for doc_id, meta in zip(ids, metas):
                if not isinstance(meta, dict):
                    continue
                pid = meta.get("photo_id")
                if pid in updates_by_photo_id:
                    new_url, new_thumb = updates_by_photo_id[pid]
                    if meta.get("storage_path") != new_url or meta.get("thumb_path") != new_thumb:
                        new_meta = dict(meta)
                        new_meta["storage_path"] = new_url
                        new_meta["thumb_path"] = new_thumb
                        upd_ids.append(doc_id)
                        upd_metas.append(new_meta)
            if upd_ids:
                for i in range(0, len(upd_ids), 200):
                    col.update(ids=upd_ids[i : i + 200], metadatas=upd_metas[i : i + 200])
            counts[kind] = len(upd_ids)
        except Exception as exc:
            print(f"Warning: could not update Chroma collection '{kind}': {exc}", flush=True)
    return counts


def _upload_one(
    photo_id: int,
    model_no: str,
    model_name: str,
    local_path: Path,
    old_thumb: str,
    storage_root: Path,
) -> tuple[int, str, str, str, str, str, Path, str]:
    raw_bytes = local_path.read_bytes()
    ext, thumb_bytes, digest = prepare_image_bytes(raw_bytes)
    secure_url, thumb_url, public_id = save_photo_assets(
        model_no,
        raw_bytes,
        ext,
        thumb_bytes,
        storage_root,
        model_name=model_name,
    )
    return photo_id, model_no, secure_url, thumb_url, public_id, digest, local_path, old_thumb


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Upload local model photos to Cloudinary and map URLs to their models in DB & ChromaDB."
    )
    parser.add_argument("--dry-run", action="store_true", help="Inspect photos to migrate without uploading")
    parser.add_argument("--delete-local", action="store_true", help="Remove local files after successful upload")
    parser.add_argument("--model-no", default="", help="Only migrate photos for one specific model_no")
    parser.add_argument("--limit", type=int, default=0, help="Max number of photos to migrate (0 = all)")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent Cloudinary upload threads")
    args = parser.parse_args()

    init_db()
    storage_root = _resolve_storage_root()
    info = storage_info(storage_root)
    print(f"Storage mode: {info['mode']} (folder: {info['cloudinary_folder'] or 'n/a'})", flush=True)

    if not args.dry_run and not is_cloudinary_enabled():
        raise SystemExit(
            "Cloudinary credentials are not configured.\n"
            "Set CLOUDINARY_URL (or CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) "
            "in backend/.env and re-run."
        )

    db = SessionLocal()
    migrated = 0
    skipped_already_cloud = 0
    missing_files = 0
    errors = 0
    chroma_updates: dict[int, tuple[str, str]] = {}

    try:
        query = (
            db.query(Photo, Model)
            .join(Model, Photo.model_id == Model.id)
            .order_by(Model.model_no.asc(), Photo.id.asc())
        )
        if args.model_no.strip():
            query = query.filter(Model.model_no == args.model_no.strip())
        rows = query.all()

        print(f"Found {len(rows)} total photo row(s) in database.", flush=True)

        pending: list[tuple[Photo, Model, Path, str]] = []
        for photo, model in rows:
            sp = (photo.storage_path or "").strip()
            if sp.startswith(("http://", "https://")) and (photo.cloudinary_public_id or "").strip():
                skipped_already_cloud += 1
                chroma_updates[photo.id] = (sp, (photo.thumb_path or sp).strip())
                continue

            local_path = storage_root / sp
            if not local_path.is_file():
                print(f"  [missing] model={model.model_no} photo_id={photo.id} path={local_path}", flush=True)
                missing_files += 1
                continue

            if args.limit and len(pending) >= args.limit:
                break

            if args.dry_run:
                print(f"  [dry-run] would upload model={model.model_no} ({model.name}) <- {sp}", flush=True)
                migrated += 1
            else:
                pending.append((photo, model, local_path, (photo.thumb_path or "").strip()))

        if not args.dry_run and pending:
            photo_by_id = {p.id: p for p, _, _, _ in pending}
            workers = max(1, min(args.workers, len(pending)))
            print(f"Uploading {len(pending)} photo(s) with {workers} worker(s)...", flush=True)

            with ThreadPoolExecutor(max_workers=workers) as pool:
                futures = {
                    pool.submit(
                        _upload_one,
                        p.id,
                        m.model_no,
                        m.name or "",
                        lp,
                        old_thumb,
                        storage_root,
                    ): (p.id, m.model_no)
                    for p, m, lp, old_thumb in pending
                }
                for fut in as_completed(futures):
                    pid, m_no = futures[fut]
                    try:
                        _, _, secure_url, thumb_url, public_id, digest, lp, old_thumb = fut.result()
                        photo = photo_by_id[pid]
                        photo.storage_path = secure_url
                        photo.thumb_path = thumb_url
                        photo.cloudinary_public_id = public_id
                        if not photo.image_sha256:
                            photo.image_sha256 = digest
                        db.commit()

                        chroma_updates[pid] = (secure_url, thumb_url)
                        migrated += 1
                        if migrated <= 5 or migrated % 25 == 0 or migrated == len(pending):
                            print(
                                f"  [uploaded {migrated}/{len(pending)}] model={m_no} photo_id={pid} -> {secure_url}",
                                flush=True,
                            )

                        if args.delete_local:
                            lp.unlink(missing_ok=True)
                            if old_thumb and not old_thumb.startswith(("http://", "https://")):
                                (storage_root / old_thumb).unlink(missing_ok=True)
                    except Exception as exc:
                        db.rollback()
                        errors += 1
                        print(f"  [error] model={m_no} photo_id={pid}: {exc}", flush=True)

        if not args.dry_run and chroma_updates:
            updated_counts = _update_chroma_metadata(storage_root, chroma_updates)
            if updated_counts:
                print(f"Updated ChromaDB metadata: {updated_counts}", flush=True)

        print(
            f"\nSummary: migrated={migrated}, already_cloudinary={skipped_already_cloud}, "
            f"missing_local={missing_files}, errors={errors}",
            flush=True,
        )
    finally:
        db.close()


if __name__ == "__main__":
    main()
