"""Bulk-import model catalogue workbooks (.xlsx with embedded images) into the backend DB & storage.

Usage (from backend/):
  python import_excels.py ../excel
  CLOUDINARY_URL=cloudinary://key:secret@cloud python import_excels.py ../excel
"""
from __future__ import annotations

import argparse
from pathlib import Path

from app.db import SessionLocal, init_db
from app.main import STORAGE_ROOT, ingest_catalogue_xlsx
from app.storage import storage_info


def main() -> None:
    parser = argparse.ArgumentParser(description="Import .xlsx model photo workbooks into Yindu Arts ERP.")
    parser.add_argument("paths", nargs="*", default=["../excel"], help="Excel file(s) or folder(s) containing .xlsx files")
    parser.add_argument("--category", default="", help="Optional default category for imported models")
    args = parser.parse_args()

    files: list[Path] = []
    for raw in args.paths:
        p = Path(raw).expanduser().resolve()
        if p.is_dir():
            files.extend(sorted(p.glob("*.xlsx")))
        elif p.is_file():
            files.append(p)
        else:
            print(f"Skipping missing path: {raw}")

    if not files:
        print("No .xlsx files found.")
        return

    init_db()
    print(f"Storage mode: {storage_info(STORAGE_ROOT)}")
    db = SessionLocal()
    try:
        for path in files:
            print(f"\nImporting {path.name} ...")
            res = ingest_catalogue_xlsx(
                db,
                path.read_bytes(),
                source_name=path.name,
                default_category=args.category,
            )
            print(
                f"  parsed={res['parsed_models']} | created={res['created_models']} | "
                f"updated={res['updated_models']} | photos_added={res['added_photos']} | "
                f"dup_photos_skipped={res['skipped_duplicate_photos']} | no_photo_skipped={res['skipped_no_photo']}"
            )
            if res["errors"]:
                print(f"  errors ({len(res['errors'])}): {res['errors'][:5]}")
    finally:
        db.close()


if __name__ == "__main__":
    main()
