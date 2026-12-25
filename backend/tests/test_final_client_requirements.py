"""Comprehensive tests for all 6 final client requirements:
1. Year -> Month organization (zero daily folders + legacy daily-sheet consolidation)
2. Unlimited columns & rows (add 25+ custom cols, rename, reorder, type change, delete+restore)
3. Excel exports with actual embedded images (multiple images, auto row heights, no raw URLs)
4. Sent PCS multi-entry format ('100 pcs - 12/12\\n50 pcs - 18/12\\n75 pcs - 20/12') + import parsing
5. Recently Deleted / Recycle Bin (soft-delete, restore, restore-all, RBAC, 30-day auto-purge, file retention)
6. Historical Remarks system (multi-note, edit history preserved, soft-delete/restore, search, Excel exports)
"""
from __future__ import annotations

import io
import os
import sys
import tempfile
import unittest
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from openpyxl import Workbook, load_workbook
from PIL import Image

_TMP_DIR = tempfile.TemporaryDirectory()
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'test_final.db'}"
os.environ["STORAGE_DIR"] = str(Path(_TMP_DIR.name) / "storage")
os.environ["VECTOR_STORE"] = "pgvector"
os.environ["WARMUP_AI_ON_BOOT"] = "false"
os.environ["EMBED_ON_UPLOAD"] = "false"
os.environ["CLOUDINARY_URL"] = ""
os.environ["CLOUDINARY_CLOUD_NAME"] = ""
os.environ["CLOUDINARY_API_KEY"] = ""
os.environ["CLOUDINARY_API_SECRET"] = ""
os.environ["AI_WORKER_URL"] = ""
os.environ["BOOTSTRAP_DEFAULT_PASSWORD"] = "TestOwner@2026"

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from app.db import (  # noqa: E402
    MonthlyOrderRow,
    MonthlyOrderSheet,
    MonthlyRowSentEntry,
    RecycleBinItem,
    SessionLocal,
    consolidate_daily_sheets_to_monthly,
)
from app.main import app  # noqa: E402


def _png_bytes(color: tuple[int, int, int], size: tuple[int, int] = (120, 120)) -> bytes:
    im = Image.new("RGB", size, color=color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _xlsx_inspect(raw: bytes) -> tuple[object, list[str], list[str]]:
    zf = zipfile.ZipFile(io.BytesIO(raw))
    names = zf.namelist()
    media = [n for n in names if n.startswith("xl/media/")]
    drawings = [n for n in names if n.startswith("xl/drawings/") and n.endswith(".xml")]
    wb = load_workbook(io.BytesIO(raw))
    return wb, media, drawings


class FinalClientRequirementsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._ctx = TestClient(app)
        cls.client = cls._ctx.__enter__()
        cls.owner = cls._login("afzal")
        cls.admin = cls._login("vikram")
        cls.emp = cls._login("anita")
        cls.sample_head = cls._login("arshad")
        cls.accounts_head = cls._login("sikandar")

        # Seed a model with 2 photos + remarks for cross-export tests
        r_m = cls.client.post(
            "/api/models",
            headers=cls.owner,
            data={
                "model_no": "FCR-100",
                "name": "Bridal Royal Lotus",
                "category": "Zardozi",
                "maker": "Afzal Workshop",
                "cost": "1250",
                "model_date": "2026-12-10",
                "remarks": "Master sample approved by buyer",
            },
            files=[
                ("photos", ("front.png", _png_bytes((220, 50, 60)), "image/png")),
                ("photos", ("detail.png", _png_bytes((40, 140, 220)), "image/png")),
            ],
        )
        assert r_m.status_code == 201, r_m.text
        cls.model_id = r_m.json()["model"]["id"]
        cls.photo_ids = [p["id"] for p in r_m.json()["model"]["photos"]]

    @classmethod
    def _login(cls, username: str) -> dict[str, str]:
        c = TestClient(app)
        r = c.post("/api/auth/login", json={"username": username, "password": "TestOwner@2026"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}", "X-Requested-With": "fetch"}

    @classmethod
    def tearDownClass(cls) -> None:
        cls._ctx.__exit__(None, None, None)
        _TMP_DIR.cleanup()

    def test_01_year_month_only_and_legacy_daily_consolidation(self) -> None:
        # Ensure full year 2027 creates 12 monthly folders Jan..Dec
        r_yr = self.client.post("/api/monthly-sheets/ensure-year", headers=self.owner, json={"year": 2027})
        self.assertEqual(r_yr.status_code, 201, r_yr.text)
        self.assertEqual(len(r_yr.json()["months"]), 12)

        # Ensure-daily resolves to monthly folder without creating daily records
        r_ed = self.client.post("/api/monthly-sheets/ensure-daily", headers=self.owner, json={"date": "2027-03-18"})
        self.assertEqual(r_ed.status_code, 200, r_ed.text)
        self.assertEqual(r_ed.json()["sheet"]["month"], 3)
        self.assertEqual(r_ed.json()["sheet"]["record_type"], "monthly")

        # POST /daily is blocked
        mar_id = r_ed.json()["sheet"]["id"]
        self.assertEqual(self.client.post(f"/api/monthly-sheets/{mar_id}/daily", headers=self.owner, json={}).status_code, 400)

        # Tree returns years descending and months Jan->Dec ascending
        r_tree = self.client.get("/api/monthly-sheets/tree?year=2027", headers=self.emp)
        self.assertEqual(r_tree.status_code, 200)
        months = r_tree.json()["years"][0]["months"]
        self.assertEqual([m["month"] for m in months], list(range(1, 13)))
        self.assertTrue(all(m.get("daily_sheets", []) == [] for m in months))

        # Simulate legacy daily sheet in DB & run consolidate_daily_sheets_to_monthly()
        db = SessionLocal()
        try:
            ds = MonthlyOrderSheet(
                parent_sheet_id=None,
                record_type="daily",
                year=2028,
                month=5,
                day=14,
                record_date="2028-05-14",
                title="2028-05-14 Daily Sheet",
                custom_columns_json='[{"key":"legacy_col","label":"Legacy Col","type":"text"}]',
                notes="Legacy note",
                version=1,
            )
            db.add(ds)
            db.flush()
            lr = MonthlyOrderRow(
                sheet_id=ds.id,
                row_order=1,
                model_no="FCR-100",
                quantity="10",
                entry_date="",
                extra_cols_json='{"legacy_col":"kept-value"}',
            )
            db.add(lr)
            db.flush()
            se = MonthlyRowSentEntry(row_id=lr.id, sheet_id=ds.id, quantity=4, unit="pcs", sent_date="2028-05-15")
            db.add(se)
            db.commit()
            lr_id = lr.id
        finally:
            db.close()

        consolidate_daily_sheets_to_monthly()

        db = SessionLocal()
        try:
            leftover = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.record_type == "daily").count()
            self.assertEqual(leftover, 0)
            migrated_row = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id == lr_id).one()
            self.assertEqual(migrated_row.entry_date, "2028-05-14")
            parent_may = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == migrated_row.sheet_id).one()
            self.assertEqual(parent_may.record_type, "monthly")
            self.assertEqual(parent_may.year, 2028)
            self.assertEqual(parent_may.month, 5)
            self.assertIn("legacy_col", parent_may.custom_columns_json)
            migrated_se = db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.row_id == lr_id).one()
            self.assertEqual(migrated_se.sheet_id, parent_may.id)
        finally:
            db.close()

    def test_02_unlimited_columns_rename_reorder_type_delete_restore(self) -> None:
        r_s = self.client.post("/api/monthly-sheets", headers=self.owner, json={"year": 2026, "month": 12, "title": "Dec 2026 Unlimited"})
        self.assertEqual(r_s.status_code, 201, r_s.text)
        sheet = r_s.json()["sheet"]
        sid = sheet["id"]
        cols = list(sheet["columns"])

        # Add 25 custom columns dynamically + rename a standard column + reorder + change type
        for i in range(1, 26):
            cols.append({"key": f"dyn_{i}", "label": f"Dynamic Field {i}", "type": "number" if i % 2 == 0 else "text"})
        cols[0]["label"] = "Design / Model Ref"
        # Move dyn_25 to position 2
        dyn25 = cols.pop()
        cols.insert(2, dyn25)

        r_up = self.client.patch(f"/api/monthly-sheets/{sid}", headers=self.owner, json={"columns": cols})
        self.assertEqual(r_up.status_code, 200, r_up.text)
        updated_cols = r_up.json()["sheet"]["columns"]
        self.assertGreaterEqual(len(updated_cols), 35)
        self.assertEqual(updated_cols[0]["label"], "Design / Model Ref")
        self.assertEqual(updated_cols[2]["key"], "dyn_25")

        # Add a row with values in dyn_1..dyn_25
        extras = {f"dyn_{i}": f"v-{i}" for i in range(1, 26)}
        r_row = self.client.post(
            f"/api/monthly-sheets/{sid}/rows",
            headers=self.owner,
            json={"model_no": "FCR-100", "entry_date": "2026-12-12", "quantity": "225 pcs", "remarks": "Unlimited col row", "extra_cols": extras},
        )
        self.assertEqual(r_row.status_code, 201, r_row.text)
        rid = r_row.json()["row"]["id"]

        # Delete column dyn_10 -> moves to Recycle Bin with cell snapshot
        r_del_c = self.client.delete(f"/api/monthly-sheets/{sid}/columns/dyn_10", headers=self.owner)
        self.assertEqual(r_del_c.status_code, 200, r_del_c.text)
        self.assertNotIn("dyn_10", [c["key"] for c in r_del_c.json()["sheet"]["columns"]])

        r_bin = self.client.get("/api/recycle-bin?item_type=monthly_column&status=deleted", headers=self.owner)
        self.assertEqual(r_bin.status_code, 200)
        col_item = next(it for it in r_bin.json()["items"] if "Dynamic Field 10" in it["item_name"])

        # Restore column -> column and cell value come right back
        r_res = self.client.post(f"/api/recycle-bin/{col_item['id']}/restore", headers=self.owner)
        self.assertEqual(r_res.status_code, 200, r_res.text)
        r_rows = self.client.get(f"/api/monthly-sheets/{sid}/rows", headers=self.emp)
        restored_row = next(x for x in r_rows.json()["items"] if x["id"] == rid)
        self.assertEqual(restored_row["extra_cols"].get("dyn_10"), "v-10")

    def test_03_sent_pcs_multiline_entries_excel_export_and_import(self) -> None:
        r_s = self.client.post("/api/monthly-sheets", headers=self.owner, json={"year": 2026, "month": 12})
        sid = r_s.json()["sheet"]["id"]
        r_row = self.client.post(
            f"/api/monthly-sheets/{sid}/rows",
            headers=self.owner,
            json={"model_no": "FCR-100", "entry_date": "2026-12-12", "quantity": "300 pcs", "order_date": "2026-12-01"},
        )
        rid = r_row.json()["row"]["id"]

        # Add 3 separate Sent PCS entries (never overwriting previous ones)
        expected_entries = [
            (100, "pcs", "2026-12-12", "First batch"),
            (50, "pcs", "2026-12-18", "Second batch"),
            (75, "pcs", "2026-12-20", "Third batch"),
        ]
        created_ids = []
        for qty, unit, dt, rem in expected_entries:
            r_e = self.client.post(
                f"/api/monthly-sheets/{sid}/rows/{rid}/sent-entries",
                headers=self.owner,
                json={"quantity": qty, "unit": unit, "sent_date": dt, "remarks": rem},
            )
            self.assertEqual(r_e.status_code, 201, r_e.text)
            created_ids.append(r_e.json()["entry"]["id"])

        # Edit middle entry & verify others untouched
        r_ed = self.client.patch(
            f"/api/monthly-sheets/{sid}/rows/{rid}/sent-entries/{created_ids[1]}",
            headers=self.owner,
            json={"remarks": "Second batch revised"},
        )
        self.assertEqual(r_ed.status_code, 200, r_ed.text)

        # Verify list endpoint returns exact formatted display
        r_list = self.client.get(f"/api/monthly-sheets/{sid}/rows/{rid}/sent-entries", headers=self.emp)
        self.assertEqual(r_list.status_code, 200)
        expected_text = "100 pcs - 12/12\n50 pcs - 18/12\n75 pcs - 20/12"
        self.assertEqual(r_list.json()["display_text"], expected_text)
        self.assertEqual(r_list.json()["total_qty"], 225.0)

        # Export sheet WITH images and verify multiline cell, auto row height, and embedded media
        r_exp = self.client.get(f"/api/monthly-sheets/{sid}/export?include_images=true", headers=self.owner)
        self.assertEqual(r_exp.status_code, 200, r_exp.text)
        wb, media, drawings = _xlsx_inspect(r_exp.content)
        self.assertGreaterEqual(len(media), 2, "Expected 2 embedded model images in monthly export")
        self.assertGreaterEqual(len(drawings), 1)
        ws = wb.active
        headers = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]
        sent_col_idx = next(i + 1 for i, h in enumerate(headers) if "Sent" in str(h) and "PCS" in str(h) or "Sent Pieces" in str(h))
        sent_val = ws.cell(row=2, column=sent_col_idx).value
        self.assertEqual(sent_val, expected_text)
        self.assertGreaterEqual(ws.row_dimensions[2].height or 0, 50)

        # Delete 1 Sent PCS entry -> moves to Recycle Bin -> restore it back
        r_del_se = self.client.delete(
            f"/api/monthly-sheets/{sid}/rows/{rid}/sent-entries/{created_ids[2]}",
            headers=self.owner,
        )
        self.assertEqual(r_del_se.status_code, 200, r_del_se.text)
        self.assertEqual(
            self.client.get(f"/api/monthly-sheets/{sid}/rows/{rid}/sent-entries", headers=self.emp).json()["total_qty"],
            150.0,
        )
        r_bin_se = self.client.get("/api/recycle-bin?item_type=sent_entry&status=deleted", headers=self.owner)
        se_bin_id = r_bin_se.json()["items"][0]["id"]
        self.assertEqual(self.client.post(f"/api/recycle-bin/{se_bin_id}/restore", headers=self.owner).status_code, 200)
        self.assertEqual(
            self.client.get(f"/api/monthly-sheets/{sid}/rows/{rid}/sent-entries", headers=self.emp).json()["display_text"],
            expected_text,
        )

        # Import Excel file with multiline Sent PCS cell -> parsed into separate MonthlyRowSentEntry rows
        wb_in = Workbook()
        ws_in = wb_in.active
        ws_in.append(["Model Number", "Entry Date", "Quantity", "Sent PCS"])
        ws_in.append(["FCR-100", "2026-12-22", "90 pcs", "40 pcs - 22/12\n50 pcs - 25/12"])
        in_buf = io.BytesIO()
        wb_in.save(in_buf)
        r_imp = self.client.post(
            f"/api/monthly-sheets/{sid}/import",
            headers=self.owner,
            files={"file": ("multi-sent.xlsx", in_buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        )
        self.assertEqual(r_imp.status_code, 200, r_imp.text)
        r_all_rows = self.client.get(f"/api/monthly-sheets/{sid}/rows?entry_date=2026-12-22", headers=self.emp)
        imp_row = next(x for x in r_all_rows.json()["items"] if x["quantity"] == "90 pcs")
        imp_entries = self.client.get(f"/api/monthly-sheets/{sid}/rows/{imp_row['id']}/sent-entries", headers=self.emp).json()
        self.assertEqual(len(imp_entries["items"]), 2)
        self.assertEqual(imp_entries["total_qty"], 90.0)

    def test_04_all_excel_exports_embed_real_images_and_remarks(self) -> None:
        # Seed sample dispatch, pricing, order + follow-up, costing, allocation, and excel record
        r_smp = self.client.post(
            "/api/sample-dispatches",
            headers=self.sample_head,
            json={"model_no": "FCR-100", "factory_name": "Unit One", "sample_sending_date": "2026-12-12", "remark_1": "Sample sent remark"},
        )
        self.assertEqual(r_smp.status_code, 201, r_smp.text)
        smp_id = r_smp.json()["sample"]["id"]
        self.client.post(
            f"/api/sample-dispatches/{smp_id}/image",
            headers=self.sample_head,
            files={"file": ("sent.png", _png_bytes((20, 200, 120)), "image/png")},
        )

        r_prc = self.client.post(
            "/api/pricing",
            headers=self.accounts_head,
            json={"model_no": "FCR-100", "rate": 200, "quantity": 5, "unit": "Per Piece", "remarks": "Buyer approved quote"},
        )
        self.assertEqual(r_prc.status_code, 201, r_prc.text)

        r_ord = self.client.post(
            "/api/orders",
            headers=self.owner,
            json={"model_no": "FCR-100", "required_qty": 20, "unit": "pcs", "customer": "Heritage Boutique", "remarks": "Priority dispatch"},
        )
        self.assertEqual(r_ord.status_code, 201, r_ord.text)
        ord_code = r_ord.json()["order"]["order_code"]
        self.client.post(
            "/api/dispatches",
            headers=self.owner,
            json={"order_code": ord_code, "qty": 5, "dispatch_date": "2026-12-15", "note": "Partial parcel"},
        )

        r_cst = self.client.post(
            "/api/costings",
            headers=self.owner,
            json={"model_no": "FCR-100", "title": "Export Test Costing", "method": "per_piece", "quantity": 10, "rate_per_piece": 100, "notes": "Costing remark"},
        )
        self.assertEqual(r_cst.status_code, 201, r_cst.text)

        r_alc = self.client.post(
            "/api/allocations",
            headers=self.emp,
            json={"model_no": "FCR-100", "material_name": "Antique gold zari thread", "required_qty": 2, "remarks": "Floor request remark"},
        )
        self.assertEqual(r_alc.status_code, 201, r_alc.text)

        endpoints = [
            ("/api/models/export?include_images=true", 2, "Master sample approved"),
            ("/api/sample-dispatches/export?include_images=true", 3, "Sample sent remark"),
            ("/api/pricing/export?include_images=true", 2, "Buyer approved quote"),
            ("/api/orders/export?include_images=true", 2, "Priority dispatch"),
            ("/api/dispatches/export?include_images=true", 2, "Partial parcel"),
            ("/api/order-tracing/export?include_images=true", 2, "Priority dispatch"),
            ("/api/costings/export?include_images=true", 2, "Costing remark"),
            ("/api/allocations/export?include_images=true", 2, "Floor request remark"),
        ]
        for url, min_media, expected_rem in endpoints:
            res = self.client.get(url, headers=self.owner)
            self.assertEqual(res.status_code, 200, f"{url} failed: {res.text[:300]}")
            wb, media, drawings = _xlsx_inspect(res.content)
            self.assertGreaterEqual(len(media), min_media, f"{url} expected >= {min_media} media images, got {len(media)}")
            self.assertGreaterEqual(len(drawings), 1, f"{url} missing drawing XML")
            ws = wb.active
            all_text = "\n".join(str(cell.value or "") for row in ws.iter_rows() for cell in row)
            self.assertNotIn("/storage/photos/", all_text, f"{url} leaked raw photo path instead of embedding image")
            self.assertIn(expected_rem, all_text, f"{url} missing remark text '{expected_rem}'")
            self.assertGreaterEqual(ws.row_dimensions[2].height or 0, 50, f"{url} row height not expanded for embedded image")

        # Similarity Excel export embeds actual model images too
        r_sim = self.client.post(
            "/api/excel/export-similarity",
            headers=self.owner,
            json={"items": [{"model_no": "FCR-100", "score": 0.94, "name": "Bridal Royal Lotus"}]},
        )
        self.assertEqual(r_sim.status_code, 200, r_sim.text)
        _, sim_media, sim_drawings = _xlsx_inspect(r_sim.content)
        self.assertGreaterEqual(len(sim_media), 2)
        self.assertGreaterEqual(len(sim_drawings), 1)

    def test_05_historical_remarks_edit_history_search_and_recycle_bin(self) -> None:
        # Create two separate historical remarks (never overwriting)
        r1 = self.client.post(
            "/api/remarks",
            headers=self.emp,
            json={"entity_type": "model", "entity_id": "FCR-100", "remark_type": "update", "text": "Initial thread sample checked"},
        )
        self.assertEqual(r1.status_code, 201, r1.text)
        rem1_id = r1.json()["remark"]["id"]

        r2 = self.client.post(
            "/api/remarks",
            headers=self.owner,
            json={"entity_type": "model", "entity_id": "FCR-100", "remark_type": "approval", "text": "UniqueNeedleToken-99 approved"},
        )
        self.assertEqual(r2.status_code, 201, r2.text)

        # Edit remark 1 -> preserves previous text inside edit_history
        r_edit = self.client.patch(
            f"/api/remarks/{rem1_id}",
            headers=self.owner,
            json={"text": "Revised thread shade confirmed"},
        )
        self.assertEqual(r_edit.status_code, 200, r_edit.text)
        edited = r_edit.json()["remark"]
        self.assertTrue(edited["edited"])
        self.assertEqual(edited["text"], "Revised thread shade confirmed")
        self.assertEqual(edited["edit_history"][0]["previous_text"], "Initial thread sample checked")
        self.assertEqual(edited["edit_history"][0]["edited_by_name"], "Afzal")

        # Search models by historical remark token
        r_srch = self.client.get("/api/models?q=UniqueNeedleToken-99", headers=self.emp)
        self.assertEqual(r_srch.status_code, 200)
        self.assertTrue(any(m["model_no"] == "FCR-100" for m in r_srch.json()["items"]))

        # Soft-delete remark 1 -> Recycle Bin -> restore
        self.assertEqual(self.client.delete(f"/api/remarks/{rem1_id}", headers=self.owner).status_code, 200)
        r_list = self.client.get("/api/remarks?entity_type=model&entity_id=FCR-100", headers=self.emp)
        self.assertNotIn(rem1_id, [x["id"] for x in r_list.json()["items"]])
        r_bin = self.client.get("/api/recycle-bin?item_type=remark_note&status=deleted", headers=self.owner)
        b_id = r_bin.json()["items"][0]["id"]
        self.assertEqual(self.client.post(f"/api/recycle-bin/{b_id}/restore", headers=self.owner).status_code, 200)
        r_list2 = self.client.get("/api/remarks?entity_type=model&entity_id=FCR-100", headers=self.emp)
        self.assertIn(rem1_id, [x["id"] for x in r_list2.json()["items"]])

    def test_06_recycle_bin_rbac_restore_and_30_day_auto_purge(self) -> None:
        # Create a disposable model with photo to test file retention + permanent deletion
        r_m = self.client.post(
            "/api/models",
            headers=self.owner,
            data={"model_no": "DEL-TEST-1", "name": "Temp Delete Model"},
            files=[("photos", ("temp.png", _png_bytes((90, 90, 200)), "image/png"))],
        )
        self.assertEqual(r_m.status_code, 201, r_m.text)
        rel_path = r_m.json()["model"]["photos"][0]["url"].replace("/storage/", "")
        disk_path = Path(os.environ["STORAGE_DIR"]) / rel_path
        self.assertTrue(disk_path.exists())

        # Soft-delete model -> moves to Recycle Bin, file KEPT on disk
        self.assertEqual(self.client.delete("/api/models/DEL-TEST-1", headers=self.owner).status_code, 200)
        self.assertEqual(self.client.get("/api/models/DEL-TEST-1", headers=self.emp).status_code, 404)
        self.assertTrue(disk_path.exists(), "Physical image must remain on disk while item is in Recycle Bin")

        # RBAC: employee cannot view Recycle Bin; admin can view/restore but NOT permanently delete; owner (Afzal) has full access
        self.assertEqual(self.client.get("/api/recycle-bin", headers=self.emp).status_code, 403)
        r_adm_list = self.client.get("/api/recycle-bin?item_type=model&status=deleted", headers=self.admin)
        self.assertEqual(r_adm_list.status_code, 200)
        bin_id = next(x["id"] for x in r_adm_list.json()["items"] if "DEL-TEST-1" in x["item_name"])
        self.assertEqual(self.client.delete(f"/api/recycle-bin/{bin_id}", headers=self.admin).status_code, 403)
        self.assertEqual(self.client.delete("/api/recycle-bin/empty?confirm=true", headers=self.admin).status_code, 403)
        self.assertEqual(self.client.delete("/api/recycle-bin/empty?confirm=false", headers=self.owner).status_code, 400)

        # Restore model -> model and photo are back
        self.assertEqual(self.client.post(f"/api/recycle-bin/{bin_id}/restore", headers=self.admin).status_code, 200)
        self.assertEqual(self.client.get("/api/models/DEL-TEST-1", headers=self.emp).status_code, 200)

        # Delete again and simulate > 30 days elapsed -> auto-purge removes item & disk file
        self.assertEqual(self.client.delete("/api/models/DEL-TEST-1", headers=self.owner).status_code, 200)
        db = SessionLocal()
        try:
            b_row = (
                db.query(RecycleBinItem)
                .filter(RecycleBinItem.item_type == "model", RecycleBinItem.status == "deleted", RecycleBinItem.item_name.ilike("%DEL-TEST-1%"))
                .one()
            )
            b_row.expires_at = datetime.now(timezone.utc) - timedelta(days=1)
            db.commit()
        finally:
            db.close()

        r_purge = self.client.post("/api/recycle-bin/purge-expired", headers=self.owner)
        self.assertEqual(r_purge.status_code, 200, r_purge.text)
        self.assertGreaterEqual(r_purge.json()["purged_count"], 1)
        self.assertFalse(disk_path.exists(), "Unreferenced disk file should be deleted after 30-day permanent purge")


if __name__ == "__main__":
    unittest.main()
