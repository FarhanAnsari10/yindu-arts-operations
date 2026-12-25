"""End-to-end tests for ERP features: multi-photo management & rename cascade, query exclusion, costing, material inventory/approvals, monthly Excel sheets, date filtering & pagination."""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook, load_workbook
from PIL import Image

_TMP_DIR = tempfile.TemporaryDirectory()
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'test_erp.db'}"
os.environ["STORAGE_DIR"] = str(Path(_TMP_DIR.name) / "storage")
os.environ["VECTOR_STORE"] = "pgvector"
os.environ["WARMUP_AI_ON_BOOT"] = "false"
os.environ["EMBED_ON_UPLOAD"] = "true"
os.environ["CLOUDINARY_URL"] = ""
os.environ["CLOUDINARY_CLOUD_NAME"] = ""
os.environ["CLOUDINARY_API_KEY"] = ""
os.environ["CLOUDINARY_API_SECRET"] = ""
os.environ["AI_WORKER_URL"] = ""
os.environ["BOOTSTRAP_DEFAULT_PASSWORD"] = "TestOwner@2026"

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from app import ai, rag  # noqa: E402
from app.main import app  # noqa: E402


def _png_bytes(color: tuple[int, int, int]) -> bytes:
    im = Image.new("RGB", (96, 96), color=color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _unit_vec(dim: int, hot_idx: int) -> list[float]:
    v = [0.0] * dim
    v[hot_idx % dim] = 1.0
    return v


class ErpFeaturesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._ctx = TestClient(app)
        cls.client = cls._ctx.__enter__()
        cls.owner_headers = cls._login("afzal")
        cls.admin_headers = cls._login("karan")
        cls.emp_headers = cls._login("anita")

    @classmethod
    def _login(cls, username: str) -> dict[str, str]:
        c = TestClient(app)
        r = c.post("/api/auth/login", json={"username": username, "password": "TestOwner@2026"})
        assert r.status_code == 200, r.text
        tok = r.json()["access_token"]
        return {"Authorization": f"Bearer {tok}", "X-Requested-With": "fetch"}

    @classmethod
    def tearDownClass(cls) -> None:
        cls._ctx.__exit__(None, None, None)
        _TMP_DIR.cleanup()

    def test_01_multi_photo_replace_reorder_and_model_no_cascade(self) -> None:
        img1 = _png_bytes((220, 40, 40))
        img2 = _png_bytes((40, 220, 40))
        img3 = _png_bytes((40, 40, 220))
        img_repl = _png_bytes((240, 200, 40))

        # Create model with 2 photos and explicit model_date
        r = self.client.post(
            "/api/models",
            headers=self.owner_headers,
            data={
                "model_no": "M-MULTI-1",
                "name": "Multi Photo Motif",
                "category": "Neckline",
                "maker": "Kareem",
                "cost": "450",
                "model_date": "2026-11-15",
            },
            files=[
                ("photos", ("p1.png", img1, "image/png")),
                ("photos", ("p2.png", img2, "image/png")),
            ],
        )
        self.assertEqual(r.status_code, 201, r.text)
        m = r.json()["model"]
        self.assertEqual(m["model_date"], "2026-11-15")
        self.assertEqual(len(m["photos"]), 2)
        p1_id, p2_id = m["photos"][0]["id"], m["photos"][1]["id"]

        # Add a 3rd photo
        r_add = self.client.post(
            "/api/models/M-MULTI-1/photos",
            headers=self.owner_headers,
            files=[("photos", ("p3.png", img3, "image/png"))],
        )
        self.assertEqual(r_add.status_code, 201, r_add.text)
        p3_id = r_add.json()["photos"][0]["id"]

        # Replace photo 2
        r_rep = self.client.put(
            f"/api/models/M-MULTI-1/photos/{p2_id}",
            headers=self.owner_headers,
            files={"photo": ("p2_new.png", img_repl, "image/png")},
        )
        self.assertEqual(r_rep.status_code, 200, r_rep.text)
        new_p2_id = r_rep.json()["replaced_photo"]["id"]
        self.assertEqual(r_rep.json()["replaced_photo"]["sort_order"], 1)

        # Reorder photos [p3, p1, new_p2_id]
        r_ord = self.client.patch(
            "/api/models/M-MULTI-1/photos/reorder",
            headers=self.owner_headers,
            json={"photo_ids": [p3_id, p1_id, new_p2_id]},
        )
        self.assertEqual(r_ord.status_code, 200, r_ord.text)
        self.assertEqual([ph["id"] for ph in r_ord.json()["model"]["photos"]], [p3_id, p1_id, new_p2_id])

        # Create related Order, Costing, Allocation, and Monthly Row referencing M-MULTI-1
        r_o = self.client.post(
            "/api/orders",
            headers=self.owner_headers,
            json={"model_no": "M-MULTI-1", "required_qty": 25, "order_date": "2026-12-01", "dispatch_date": "2026-12-05", "delivery_date": "2026-12-20", "customer": "Zara"},
        )
        self.assertEqual(r_o.status_code, 201, r_o.text)
        r_c = self.client.post(
            "/api/costings",
            headers=self.owner_headers,
            json={"model_no": "M-MULTI-1", "method": "per_piece", "quantity": 10, "rate_per_piece": 120, "material_cost": 300, "status": "Confirmed"},
        )
        self.assertEqual(r_c.status_code, 201, r_c.text)
        r_a = self.client.post(
            "/api/allocations",
            headers=self.emp_headers,
            json={"model_no": "M-MULTI-1", "material_name": "Raw Silk Thread", "required_qty": 5, "unit": "spools"},
        )
        self.assertEqual(r_a.status_code, 201, r_a.text)
        r_s = self.client.post("/api/monthly-sheets", headers=self.owner_headers, json={"year": 2026, "month": 12})
        self.assertEqual(r_s.status_code, 201, r_s.text)
        sheet_id = r_s.json()["sheet"]["id"]
        r_row = self.client.post(
            f"/api/monthly-sheets/{sheet_id}/rows",
            headers=self.owner_headers,
            json={"model_no": "M-MULTI-1", "quantity": "25", "order_date": "2026-12-01"},
        )
        self.assertEqual(r_row.status_code, 201, r_row.text)

        # Rename M-MULTI-1 -> M-RENAMED-99 & edit model_date
        r_ren = self.client.patch(
            "/api/models/M-MULTI-1",
            headers=self.owner_headers,
            json={"model_no": "M-RENAMED-99", "model_date": "2026-11-20", "cost": 600},
        )
        self.assertEqual(r_ren.status_code, 200, r_ren.text)
        self.assertEqual(r_ren.json()["model"]["model_no"], "M-RENAMED-99")
        self.assertEqual(r_ren.json()["model"]["model_date"], "2026-11-20")

        # Verify cascading update via /api/models/M-RENAMED-99/context
        r_ctx = self.client.get("/api/models/M-RENAMED-99/context", headers=self.emp_headers)
        self.assertEqual(r_ctx.status_code, 200, r_ctx.text)
        ctx = r_ctx.json()
        self.assertEqual(ctx["model"]["model_no"], "M-RENAMED-99")
        self.assertEqual(len(ctx["orders"]), 1)
        self.assertEqual(ctx["orders"][0]["model_no"], "M-RENAMED-99")
        self.assertEqual(len(ctx["costings"]), 1)
        self.assertEqual(ctx["costings"][0]["model_no"], "M-RENAMED-99")
        self.assertEqual(len(ctx["monthly_records"]), 1)
        self.assertEqual(ctx["monthly_records"][0]["model_no"], "M-RENAMED-99")

        # Old model_no should 404
        r_old = self.client.get("/api/models/M-MULTI-1", headers=self.emp_headers)
        self.assertEqual(r_old.status_code, 404)

    def test_02_ai_image_search_excludes_query_image(self) -> None:
        img_same = _png_bytes((10, 120, 240))
        img_other = _png_bytes((240, 120, 10))
        with (
            patch.object(ai, "has_local_vision", return_value=False),
            patch.object(rag, "_openclip_available", return_value=False),
        ):
            self.client.post(
                "/api/models",
                headers=self.owner_headers,
                data={
                    "model_no": "Q-EX-SRC",
                    "name": "Query Source Model",
                    "dinov2_vecs_json": json.dumps([_unit_vec(384, 1)]),
                },
                files=[("photos", ("same.png", img_same, "image/png"))],
            )
            self.client.post(
                "/api/models",
                headers=self.owner_headers,
                data={
                    "model_no": "Q-EX-SIM",
                    "name": "Similar Target Model",
                    "dinov2_vecs_json": json.dumps([_unit_vec(384, 1)]),
                },
                files=[("photos", ("other.png", img_other, "image/png"))],
            )
            res = self.client.post(
                "/api/rag/search",
                headers=self.emp_headers,
                data={
                    "vector_store": "pgvector",
                    "mode": "dinov2",
                    "exclude_query_image": "true",
                    "top_k": "10",
                    "dinov2_vecs_json": json.dumps([_unit_vec(384, 1)]),
                },
                files={"file": ("same.png", img_same, "image/png")},
            )
            self.assertEqual(res.status_code, 200, res.text)
            hit_nos = [h["model"]["model_no"] for h in res.json()["results"]]
            self.assertNotIn("Q-EX-SRC", hit_nos)
            self.assertIn("Q-EX-SIM", hit_nos)

    def test_03_costing_methods_and_persistence(self) -> None:
        # Create per-hour + additional labour + operational + custom charges + adjustment costing
        r = self.client.post(
            "/api/costings",
            headers=self.emp_headers,
            json={
                "model_no": "M-RENAMED-99",
                "title": "Sample Batch Costing",
                "method": "hybrid",
                "quantity": 10,
                "rate_per_piece": 50,
                "hours": 4,
                "hourly_rate": 100,
                "labour_hours": 5,
                "labour_hourly_rate": 80,
                "material_cost": 700,
                "additional_labour_cost": 150,
                "operational_cost": 100,
                "custom_charges": [{"label": "Dyeing", "amount": 250}, {"label": "QC", "amount": 50}],
                "adjustment_amount": -50,
                "status": "Estimated",
                "costing_by": "Anita",
            },
        )
        self.assertEqual(r.status_code, 201, r.text)
        c = r.json()["costing"]
        # 10*50=500 + 4*100=400 + 5*80=400 + 700 + 150 + 100 + 300 - 50 = 2500
        self.assertEqual(c["total_cost"], 2500.0)
        self.assertEqual(c["cost_per_piece"], 250.0)

        # Edit and mark Confirmed
        r_u = self.client.patch(
            f"/api/costings/{c['id']}",
            headers=self.owner_headers,
            json={"status": "Confirmed", "quantity": 20, "sync_to_model": True},
        )
        self.assertEqual(r_u.status_code, 200, r_u.text)
        cu = r_u.json()["costing"]
        # 20*50=1000 + 400 + 400 + 700 + 150 + 100 + 300 - 50 = 3000 -> 150/pc
        self.assertEqual(cu["total_cost"], 3000.0)
        self.assertEqual(cu["cost_per_piece"], 150.0)
        self.assertEqual(cu["status"], "Confirmed")

        # Model cost synced
        rm = self.client.get("/api/models/M-RENAMED-99", headers=self.emp_headers)
        self.assertEqual(rm.json()["model"]["cost"], 150.0)

    def test_04_materials_shortages_and_owner_approval_workflow(self) -> None:
        # List seeded materials & add a new one with 12 spools stock
        r_m = self.client.post(
            "/api/materials",
            headers=self.owner_headers,
            json={"name": "Gold Zari Cone", "category": "Thread", "unit": "cones", "stock_qty": 12, "reorder_level": 5, "unit_cost": 180},
        )
        self.assertEqual(r_m.status_code, 201, r_m.text)
        mat_id = r_m.json()["material"]["id"]

        # Save model BOM requiring 20 cones (so shortage = 8!)
        r_bom = self.client.put(
            "/api/models/M-RENAMED-99/materials",
            headers=self.emp_headers,
            json={"items": [{"material_id": mat_id, "required_qty": 20}]},
        )
        self.assertEqual(r_bom.status_code, 200, r_bom.text)
        bom_item = r_bom.json()["items"][0]
        self.assertEqual(bom_item["shortage_qty"], 8.0)
        self.assertEqual(bom_item["status"], "Insufficient")

        # Employee requests 15 cones (> 12 stock) -> Pending, stock unchanged (12)
        r_req1 = self.client.post(
            "/api/allocations",
            headers=self.emp_headers,
            json={"model_no": "M-RENAMED-99", "material_id": mat_id, "required_qty": 15, "note": "Need for batch"},
        )
        self.assertEqual(r_req1.status_code, 201, r_req1.text)
        a1 = r_req1.json()["allocation"]
        self.assertEqual(a1["status"], "Pending")
        self.assertEqual(a1["shortage_qty"], 3.0)
        self.assertEqual(a1["availability_status"], "Insufficient")

        # Employee & Admin CANNOT approve (403)
        self.assertEqual(
            self.client.post(f"/api/allocations/{a1['id']}/decide", headers=self.emp_headers, json={"decision": "approve"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(f"/api/allocations/{a1['id']}/decide", headers=self.admin_headers, json={"decision": "approve"}).status_code,
            403,
        )

        # Owner trying to approve while stock insufficient -> 409 (stock remains 12)
        r_insuf = self.client.post(
            f"/api/allocations/{a1['id']}/decide",
            headers=self.owner_headers,
            json={"decision": "approve"},
        )
        self.assertEqual(r_insuf.status_code, 409, r_insuf.text)

        # Owner restocks +10 cones -> 22 cones
        r_restock = self.client.patch(
            f"/api/materials/{mat_id}",
            headers=self.owner_headers,
            json={"delta_qty": 10, "adjust_note": "Supplier delivery"},
        )
        self.assertEqual(r_restock.status_code, 200, r_restock.text)
        self.assertEqual(r_restock.json()["material"]["stock_qty"], 22.0)

        # Owner approves -> stock drops to 7.0 & movement logged
        r_app = self.client.post(
            f"/api/allocations/{a1['id']}/decide",
            headers=self.owner_headers,
            json={"decision": "approve", "note": "Approved for floor"},
        )
        self.assertEqual(r_app.status_code, 200, r_app.text)
        self.assertEqual(r_app.json()["allocation"]["status"], "Approved")
        self.assertEqual(r_app.json()["material"]["stock_qty"], 7.0)

        # Owner cannot self-approve own request
        r_own = self.client.post(
            "/api/allocations",
            headers=self.owner_headers,
            json={"material_id": mat_id, "required_qty": 2},
        )
        self.assertEqual(r_own.status_code, 201)
        self_id = r_own.json()["allocation"]["id"]
        self.assertEqual(
            self.client.post(f"/api/allocations/{self_id}/decide", headers=self.owner_headers, json={"decision": "approve"}).status_code,
            403,
        )

        # Movements recorded
        r_mv = self.client.get(f"/api/material-movements?material_id={mat_id}", headers=self.emp_headers)
        self.assertEqual(r_mv.status_code, 200)
        types = [mv["movement_type"] for mv in r_mv.json()["items"]]
        self.assertIn("allocation_approved", types)
        self.assertIn("stock_in", types)

    def test_05_monthly_order_status_sheets_dates_and_excel_io(self) -> None:
        # Create Nov 2026 & Dec 2026 separately without overwriting
        r_nov = self.client.post("/api/monthly-sheets", headers=self.owner_headers, json={"year": 2026, "month": 11, "title": "November 2026 Status"})
        r_dec = self.client.post(
            "/api/monthly-sheets",
            headers=self.owner_headers,
            json={"year": 2026, "month": 12, "title": "December 2026 Order Status", "custom_columns": [{"key": "buyer_po", "label": "Buyer PO", "type": "text"}]},
        )
        self.assertEqual(r_nov.status_code, 201)
        self.assertEqual(r_dec.status_code, 201)
        nov_id = r_nov.json()["sheet"]["id"]
        dec_id = r_dec.json()["sheet"]["id"]

        # Import an Excel file into Dec 2026 sheet
        wb = Workbook()
        ws = wb.active
        ws.append(["Model Number", "Quantity / Requirement", "Order Date", "Material Dispatch Date", "Received Designs", "Sent Pieces / Quantity and Date", "Estimated / Confirmed Delivery Date", "Factory / Name / Pax", "Costing By", "Remarks", "Buyer PO"])
        ws.append(["M-RENAMED-99", "50 pcs", "2026-12-03", "2026-12-06", "20", "15 pcs on 2026-12-12", "2026-12-28", "Unit A / Kareem / 6", "Anita", "Urgent sample", "PO-8821"])
        buf = io.BytesIO()
        wb.save(buf)

        r_imp = self.client.post(
            f"/api/monthly-sheets/{dec_id}/import",
            headers=self.owner_headers,
            files={"file": ("dec-2026.xlsx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        )
        self.assertEqual(r_imp.status_code, 200, r_imp.text)
        self.assertEqual(r_imp.json()["inserted"], 1)

        # Verify November stays isolated (0 rows) and Dec has auto-populated image + custom column
        r_nov_rows = self.client.get(f"/api/monthly-sheets/{nov_id}/rows", headers=self.emp_headers)
        self.assertEqual(r_nov_rows.json()["total"], 0)

        r_dec_rows = self.client.get(f"/api/monthly-sheets/{dec_id}/rows?date_field=material_dispatch_date&from=2026-12-05&to=2026-12-08", headers=self.emp_headers)
        self.assertEqual(r_dec_rows.status_code, 200)
        rows = r_dec_rows.json()["items"]
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["model_no"], "M-RENAMED-99")
        self.assertTrue(row["image_url"])
        self.assertEqual(row["sent_pieces_date"], "2026-12-12")
        self.assertEqual(row["extra_cols"].get("buyer_po"), "PO-8821")

        # Export Excel & inspect exported workbook headers/values
        r_exp = self.client.get(f"/api/monthly-sheets/{dec_id}/export", headers=self.owner_headers)
        self.assertEqual(r_exp.status_code, 200, r_exp.text)
        out_wb = load_workbook(io.BytesIO(r_exp.content))
        out_ws = out_wb.active
        exported_headers = [c.value for c in out_ws[1]]
        self.assertIn("Entry Date", exported_headers)
        self.assertIn("Model Number", exported_headers)
        self.assertIn("Buyer PO", exported_headers)
        entry_col = exported_headers.index("Entry Date") + 1
        model_col = exported_headers.index("Model Number") + 1
        self.assertEqual(out_ws.cell(row=2, column=entry_col).value, "2026-12-03")
        self.assertEqual(out_ws.cell(row=2, column=model_col).value, "M-RENAMED-99")

    def test_06_model_date_filters_and_pagination(self) -> None:
        r = self.client.get("/api/models?date_field=model_date&from=2026-11-18&to=2026-11-22&limit=1", headers=self.emp_headers)
        self.assertEqual(r.status_code, 200, r.text)
        data = r.json()
        self.assertGreaterEqual(data["total"], 1)
        self.assertEqual(data["items"][0]["model_no"], "M-RENAMED-99")
        self.assertIn("has_more", data)

    def test_07_newly_added_model_immediately_searchable_in_ai_search(self) -> None:
        fresh_img = _png_bytes((55, 195, 130))
        with (
            patch.object(ai, "has_local_vision", return_value=False),
            patch.object(rag, "_openclip_available", return_value=False),
        ):
            r_new = self.client.post(
                "/api/models",
                headers=self.owner_headers,
                data={
                    "model_no": "YN-BRANDNEW-1",
                    "name": "Emerald Lotus Zardozi Patch",
                    "category": "Zardozi",
                    "dinov2_vecs_json": json.dumps([_unit_vec(384, 7)]),
                },
                files=[("photos", ("lotus.png", fresh_img, "image/png"))],
            )
            self.assertEqual(r_new.status_code, 201, r_new.text)

            # 1) Default AI photo search (exclude_query_image=false) finds the newly created model #1
            r_img = self.client.post(
                "/api/rag/search",
                headers=self.emp_headers,
                data={
                    "vector_store": "pgvector",
                    "mode": "hybrid",
                    "top_k": "10",
                    "dinov2_vecs_json": json.dumps([_unit_vec(384, 7)]),
                },
                files={"file": ("lotus.png", fresh_img, "image/png")},
            )
            self.assertEqual(r_img.status_code, 200, r_img.text)
            img_nos = [h["model"]["model_no"] for h in r_img.json()["results"]]
            self.assertIn("YN-BRANDNEW-1", img_nos)
            self.assertEqual(img_nos[0], "YN-BRANDNEW-1")

            # 2) AI text search by design name & model number finds it immediately
            r_name = self.client.post(
                "/api/rag/search",
                headers=self.emp_headers,
                data={"vector_store": "pgvector", "mode": "hybrid", "query": "Emerald Lotus Zardozi Patch", "top_k": "10"},
            )
            self.assertEqual(r_name.status_code, 200, r_name.text)
            self.assertEqual(r_name.json()["results"][0]["model"]["model_no"], "YN-BRANDNEW-1")

            r_no = self.client.post(
                "/api/rag/search",
                headers=self.emp_headers,
                data={"vector_store": "pgvector", "mode": "hybrid", "query": "YN-BRANDNEW-1", "top_k": "10"},
            )
            self.assertEqual(r_no.status_code, 200, r_no.text)
            self.assertEqual(r_no.json()["results"][0]["model"]["model_no"], "YN-BRANDNEW-1")

            # 3) Even when background_embed=true, model is immediately searchable by text/model_no
            r_bg = self.client.post(
                "/api/models",
                headers=self.owner_headers,
                data={
                    "model_no": "YN-BG-77",
                    "name": "Silver Paisley Velvet Motif",
                    "background_embed": "true",
                },
                files=[("photos", ("paisley.png", _png_bytes((200, 200, 210)), "image/png"))],
            )
            self.assertEqual(r_bg.status_code, 201, r_bg.text)
            r_bg_s = self.client.post(
                "/api/rag/search",
                headers=self.emp_headers,
                data={"vector_store": "pgvector", "mode": "hybrid", "query": "Silver Paisley Velvet Motif", "top_k": "10"},
            )
            self.assertEqual(r_bg_s.status_code, 200, r_bg_s.text)
            self.assertEqual(r_bg_s.json()["results"][0]["model"]["model_no"], "YN-BG-77")

    def test_08_time_based_costing_exact_example_and_work_categories(self) -> None:
        # 1) Exact prompt formula example: Hours=1, Minutes=10, Rate=₹50/hr -> Labour ₹58.33, Material ₹50 -> Total ₹108.33
        r_ex = self.client.post(
            "/api/costings",
            headers=self.owner_headers,
            json={
                "model_no": "M-RENAMED-99",
                "title": "Time-Based Example Verification",
                "method": "per_hour",
                "quantity": 1,
                "hours": 1,
                "minutes": 10,
                "hourly_rate": 50,
                "material_cost": 50,
                "additional_charges": 0,
                "status": "Estimated",
            },
        )
        self.assertEqual(r_ex.status_code, 201, r_ex.text)
        c_ex = r_ex.json()["costing"]
        self.assertAlmostEqual(c_ex["labour_cost"], 58.33, places=2)
        self.assertAlmostEqual(c_ex["total_cost"], 108.33, places=2)

        # 2) Verify seeded hierarchical embroidery & work categories
        r_wc = self.client.get("/api/work-categories", headers=self.emp_headers)
        self.assertEqual(r_wc.status_code, 200, r_wc.text)
        tree = r_wc.json()["tree"]
        main_3d = next((m for m in tree if m["name"] == "3D, Floral, Motifs & Appliqué Work"), None)
        self.assertIsNotNone(main_3d)
        sub_names = {s["name"]: s for s in main_3d["children"]}
        self.assertIn("3D Floral Work", sub_names)
        self.assertIn("Motif Work", sub_names)
        floral_types = {w["name"] for w in sub_names["3D Floral Work"]["children"]}
        motif_types = {w["name"] for w in sub_names["Motif Work"]["children"]}
        for required_f in (
            "3D Appliqué Work", "Fabric Appliqué", "Organza Appliqué", "Net Appliqué",
            "Velvet Appliqué", "Lace Appliqué", "Satin Flower Work", "Chiffon Petal Work",
            "Organza Petal Work", "Ribbon Work", "3D Ribbon Embroidery", "Stumpwork",
            "Raised Embroidery", "Sculpted Embroidery",
        ):
            self.assertIn(required_f, floral_types)
        for required_m in (
            "Patchwork", "Embroidered Patches", "Appliqué Motifs", "Botanical Motifs",
            "Animal & Creature Motifs", "Dragon / Lion Motif Work", "Butterfly Motif Work",
            "Architectural / Pagoda Motif Work", "Vase / Floral Spray Motif Work",
        ):
            self.assertIn(required_m, motif_types)

        # 3) Custom category CRUD (add -> edit -> disable)
        motif_sub_id = sub_names["Motif Work"]["id"]
        r_add = self.client.post(
            "/api/work-categories",
            headers=self.owner_headers,
            json={"name": "Celestial Sunburst Motif", "level": "work_type", "parent_id": motif_sub_id, "default_hourly_rate": 120},
        )
        self.assertEqual(r_add.status_code, 201, r_add.text)
        custom_id = r_add.json()["category"]["id"]
        r_edit = self.client.patch(
            f"/api/work-categories/{custom_id}",
            headers=self.owner_headers,
            json={"name": "Royal Sunburst Motif", "default_hourly_rate": 150},
        )
        self.assertEqual(r_edit.status_code, 200)
        self.assertEqual(r_edit.json()["category"]["name"], "Royal Sunburst Motif")
        r_dis = self.client.delete(f"/api/work-categories/{custom_id}", headers=self.owner_headers)
        self.assertEqual(r_dis.status_code, 200)
        self.assertTrue(r_dis.json()["disabled"])

        # 4) Multiple work category items under one costing & model with automatic totals
        r_multi = self.client.post(
            "/api/costings",
            headers=self.owner_headers,
            json={
                "model_no": "M-RENAMED-99",
                "title": "Bridal 3D Floral + Motif",
                "method": "hybrid",
                "quantity": 1,
                "sync_work_categories_to_model": True,
                "work_items": [
                    {
                        "main_category": "3D, Floral, Motifs & Appliqué Work",
                        "subcategory": "3D Floral Work",
                        "work_type": "Organza Appliqué",
                        "hours": 1,
                        "minutes": 10,
                        "hourly_rate": 50,
                        "material_cost": 50,
                        "additional_charges": 0,
                    },
                    {
                        "main_category": "3D, Floral, Motifs & Appliqué Work",
                        "subcategory": "Motif Work",
                        "work_type": "Dragon / Lion Motif Work",
                        "hours": 2,
                        "minutes": 0,
                        "hourly_rate": 100,
                        "material_cost": 75,
                        "additional_charges": 25,
                    },
                ],
                "status": "Confirmed",
            },
        )
        self.assertEqual(r_multi.status_code, 201, r_multi.text)
        cm = r_multi.json()["costing"]
        # Item 1 = 58.33 + 50 = 108.33; Item 2 = 200 + 75 + 25 = 300; Total = 408.33
        self.assertAlmostEqual(cm["total_cost"], 408.33, places=2)
        self.assertEqual(len(cm["work_items"]), 2)

        # Verify saved to model context
        r_ctx = self.client.get("/api/models/M-RENAMED-99/context", headers=self.emp_headers)
        self.assertEqual(r_ctx.status_code, 200)
        self.assertEqual(len(r_ctx.json()["work_categories"]), 2)

    def test_09_model_history_and_optimistic_locking(self) -> None:
        r_m = self.client.get("/api/models/M-RENAMED-99", headers=self.emp_headers)
        self.assertEqual(r_m.status_code, 200)
        cur_v = r_m.json()["model"]["version"]

        # Stale version returns 409 Conflict
        r_stale = self.client.patch(
            "/api/models/M-RENAMED-99",
            headers=self.owner_headers,
            json={"name": "Conflicting Edit", "expected_version": cur_v - 1},
        )
        self.assertEqual(r_stale.status_code, 409, r_stale.text)

        # Current version succeeds & bumps version
        r_ok = self.client.patch(
            "/api/models/M-RENAMED-99",
            headers=self.owner_headers,
            json={"name": "Updated Motif Name", "expected_version": cur_v},
        )
        self.assertEqual(r_ok.status_code, 200, r_ok.text)
        self.assertEqual(r_ok.json()["model"]["version"], cur_v + 1)

        # Modification history includes our edits
        r_hist = self.client.get("/api/models/M-RENAMED-99/history", headers=self.emp_headers)
        self.assertEqual(r_hist.status_code, 200)
        self.assertGreaterEqual(len(r_hist.json()["items"]), 1)

    def test_10_hierarchical_year_month_daily_sheets_and_unlimited_columns(self) -> None:
        # Year -> Month organization only: ensure-daily resolves to the monthly folder without creating daily sheets
        r_d4 = self.client.post(
            "/api/monthly-sheets/ensure-daily",
            headers=self.owner_headers,
            json={"date": "2026-12-04"},
        )
        self.assertEqual(r_d4.status_code, 200, r_d4.text)
        d4 = r_d4.json()["sheet"]
        parent_id = r_d4.json()["parent"]["id"]
        self.assertEqual(d4["id"], parent_id)
        self.assertEqual(d4["record_type"], "monthly")
        self.assertTrue(r_d4.json().get("daily_folders_disabled"))

        # Explicit separate daily folder creation is disabled
        r_no_daily = self.client.post(
            f"/api/monthly-sheets/{parent_id}/daily",
            headers=self.owner_headers,
            json={"generate_all_days": True},
        )
        self.assertEqual(r_no_daily.status_code, 400, r_no_daily.text)

        # Add 12 custom columns (> 8-column limit removed!)
        custom_cols = [{"key": f"custom_field_{i}", "label": f"Custom Col {i}", "type": "text"} for i in range(1, 13)]
        r_cols = self.client.patch(
            f"/api/monthly-sheets/{parent_id}",
            headers=self.owner_headers,
            json={"custom_columns": custom_cols},
        )
        self.assertEqual(r_cols.status_code, 200, r_cols.text)
        self.assertEqual(len(r_cols.json()["sheet"]["custom_columns"]), 12)

        # Add row retaining its actual entry_date (2026-12-04) inside the monthly folder
        extra_vals = {f"custom_field_{i}": f"Val {i}" for i in range(1, 13)}
        r_row = self.client.post(
            f"/api/monthly-sheets/{parent_id}/rows",
            headers=self.owner_headers,
            json={
                "model_no": "M-RENAMED-99",
                "entry_date": "2026-12-04",
                "quantity": "40",
                "remarks": "Day 4 entry",
                "extra_cols": extra_vals,
            },
        )
        self.assertEqual(r_row.status_code, 201, r_row.text)
        row_obj = r_row.json()["row"]
        self.assertEqual(row_obj["entry_date"], "2026-12-04")
        self.assertEqual(row_obj["extra_cols"]["custom_field_12"], "Val 12")

        # Optimistic concurrency on row edit
        r_row_stale = self.client.patch(
            f"/api/monthly-sheets/{parent_id}/rows/{row_obj['id']}",
            headers=self.owner_headers,
            json={"remarks": "Conflict", "expected_version": row_obj["version"] - 1},
        )
        self.assertEqual(r_row_stale.status_code, 409)

        # Folder tree returns strictly Year -> Month (no separate daily_sheets)
        r_tree = self.client.get("/api/monthly-sheets/tree?year=2026", headers=self.emp_headers)
        self.assertEqual(r_tree.status_code, 200)
        yr_2026 = r_tree.json()["years"][0]
        self.assertEqual(yr_2026["year"], 2026)
        dec_node = next((m for m in yr_2026["months"] if m["id"] == parent_id), None)
        self.assertIsNotNone(dec_node)
        self.assertEqual(dec_node.get("daily_sheets", []), [])

        # Cross-month search finds the entry inside December 2026
        r_srch = self.client.get("/api/monthly-sheets/search?q=Val+12&year=2026&month=12", headers=self.emp_headers)
        self.assertEqual(r_srch.status_code, 200)
        self.assertEqual(r_srch.json()["total"], 1)
        self.assertEqual(r_srch.json()["items"][0]["entry_date"], "2026-12-04")

        # Single-sheet Excel export contains all 12 custom columns + row data
        r_exp = self.client.get(f"/api/monthly-sheets/{parent_id}/export?include_images=false", headers=self.owner_headers)
        self.assertEqual(r_exp.status_code, 200)
        out_wb = load_workbook(io.BytesIO(r_exp.content))
        self.assertEqual(len(out_wb.sheetnames), 1)
        exported_headers = [c.value for c in out_wb.active[1]]
        self.assertIn("Custom Col 12", exported_headers)

    def test_11_fast_numpy_cached_image_search_with_costing_and_pagination(self) -> None:
        r_s = self.client.post(
            "/api/search/image",
            headers=self.emp_headers,
            data={"top_k": "2", "offset": "0", "exclude_query_image": "false"},
            files={"file": ("query.png", _png_bytes((10, 120, 240)), "image/png")},
        )
        self.assertEqual(r_s.status_code, 200, r_s.text)
        data = r_s.json()
        self.assertIn("search_backend", data)
        self.assertIn("has_more", data)
        self.assertIn("offset", data)
        if data["results"]:
            self.assertIn("costing_summary", data["results"][0])

    def test_12_order_units_optional_delivery_edit_and_model_search_ranking(self) -> None:
        # 1) Create order with custom item name, unit='meters', decimal qty, and empty delivery_date
        r_create = self.client.post(
            "/api/orders",
            headers=self.owner_headers,
            json={
                "model_no": "M-RENAMED-99",
                "item": "embroidery motifs",
                "customer": "jack",
                "location": "jamal",
                "required_qty": 12.5,
                "unit": "meters",
                "order_date": "2026-12-19",
                "delivery_date": "",
                "notes": "pahle jaise banna hai",
            },
        )
        self.assertEqual(r_create.status_code, 201, r_create.text)
        order = r_create.json()["order"]
        self.assertEqual(order["item"], "embroidery motifs")
        self.assertEqual(order["unit"], "meters")
        self.assertEqual(order["required_qty"], 12.5)
        self.assertEqual(order["delivery_date"], "")

        # 2) Dispatch 5 meters, verify over-dispatch message uses 'meters'
        r_d_ok = self.client.post(
            "/api/dispatches",
            headers=self.owner_headers,
            json={"order_code": order["order_code"], "qty": 5, "dispatch_date": "2026-12-20"},
        )
        self.assertEqual(r_d_ok.status_code, 201, r_d_ok.text)
        r_d_over = self.client.post(
            "/api/dispatches",
            headers=self.owner_headers,
            json={"order_code": order["order_code"], "qty": 10, "dispatch_date": "2026-12-20"},
        )
        self.assertEqual(r_d_over.status_code, 400)
        self.assertIn("meters", r_d_over.json()["detail"])

        # 3) Reject reducing required_qty below dispatched (5), then edit delivery_date & unit='sets'
        r_bad_qty = self.client.patch(
            f"/api/orders/{order['order_code']}",
            headers=self.owner_headers,
            json={"required_qty": 3},
        )
        self.assertEqual(r_bad_qty.status_code, 400)

        r_edit = self.client.patch(
            f"/api/orders/{order['order_code']}",
            headers=self.owner_headers,
            json={"delivery_date": "2026-12-28", "unit": "sets", "required_qty": 15},
        )
        self.assertEqual(r_edit.status_code, 200, r_edit.text)
        updated = r_edit.json()["order"]
        self.assertEqual(updated["delivery_date"], "2026-12-28")
        self.assertEqual(updated["unit"], "sets")
        self.assertEqual(updated["required_qty"], 15.0)

        # 4) Reject zero/negative required_qty instead of silently clamping to 1
        r_zero = self.client.post(
            "/api/orders",
            headers=self.owner_headers,
            json={"model_no": "M-RENAMED-99", "required_qty": 0},
        )
        self.assertEqual(r_zero.status_code, 422)

        # 5) Smart model search ranking: exact '400' ranks before '4001' and '1400'
        for mno in ("1400", "4001", "400"):
            self.client.post(
                "/api/models",
                headers=self.owner_headers,
                data={"model_no": mno, "name": f"Model {mno}"},
            )
        r_q = self.client.get("/api/models?q=400&limit=10", headers=self.emp_headers)
        self.assertEqual(r_q.status_code, 200, r_q.text)
        nos = [it["model_no"] for it in r_q.json()["items"]]
        self.assertEqual(nos[:3], ["400", "4001", "1400"])

    def _login_as(self, username: str) -> dict[str, str]:
        return self._login(username)

    def test_13_employee_roles_and_owner_protection(self) -> None:
        # Ensure all 5 named employee accounts exist with expected roles
        r_users = self.client.get("/api/users", headers=self.owner_headers)
        self.assertEqual(r_users.status_code, 200, r_users.text)
        by_user = {u["username"]: u for u in r_users.json()["items"]}
        for uname, expected_role in (
            ("afzal", "owner"),
            ("arshad", "sample_head"),
            ("aarti", "order_manager"),
            ("sikandar", "accounts_head"),
            ("simran", "client_dispatch"),
        ):
            self.assertIn(uname, by_user, f"Missing seeded account {uname}")
            self.assertEqual(by_user[uname]["role"], expected_role)

        # Nobody can downgrade/delete Afzal (owner)
        afzal_id = by_user["afzal"]["id"]
        r_bad = self.client.patch(
            f"/api/users/{afzal_id}",
            headers=self.owner_headers,
            json={"role": "employee"},
        )
        self.assertIn(r_bad.status_code, (400, 403), r_bad.text)

    def test_14_sample_dispatches_crud_image_custom_cols_and_history(self) -> None:
        arshad_hdr = self._login_as("arshad")
        sikandar_hdr = self._login_as("sikandar")

        # Save custom columns (allowed for arshad / sample_head, denied for sikandar / accounts_head)
        self.assertEqual(
            self.client.put(
                "/api/custom-fields/sample_dispatches",
                headers=sikandar_hdr,
                json={"columns": [{"label": "Rack Bin", "type": "text"}]},
            ).status_code,
            403,
        )
        r_cf = self.client.put(
            "/api/custom-fields/sample_dispatches",
            headers=arshad_hdr,
            json={"columns": [{"label": "Rack Bin", "type": "text"}, {"label": "Weight (g)", "type": "number"}]},
        )
        self.assertEqual(r_cf.status_code, 200, r_cf.text)
        self.assertEqual(len(r_cf.json()["columns"]), 2)

        # Create sample dispatch
        r_s = self.client.post(
            "/api/sample-dispatches",
            headers=arshad_hdr,
            json={
                "model_no": "400",
                "factory_name": "Jaipur Zari Works",
                "sample_sent_by": "Arshad",
                "sample_sending_date": "2026-12-19",
                "remark_1": "Handle carefully",
                "extra_cols": {"rack_bin": "B-12", "weight_g": 240},
            },
        )
        self.assertEqual(r_s.status_code, 201, r_s.text)
        smp = r_s.json()["sample"]
        self.assertEqual(smp["model_no"], "400")
        self.assertEqual(smp["extra_cols"]["rack_bin"], "B-12")
        self.assertEqual(len(smp["history"]), 1)

        # Upload sent sample image & serve it back
        r_img = self.client.post(
            f"/api/sample-dispatches/{smp['id']}/image",
            headers=arshad_hdr,
            files={"file": ("sample.png", _png_bytes((20, 120, 200)), "image/png")},
        )
        self.assertEqual(r_img.status_code, 200, r_img.text)
        img_url = r_img.json()["sample"]["sent_sample_image_url"]
        self.assertTrue(img_url.startswith("/api/sample-dispatches/file/"))
        r_get_img = self.client.get(img_url, headers=arshad_hdr)
        self.assertEqual(r_get_img.status_code, 200)

        # Update return date & receiving factory -> appends history
        r_up = self.client.patch(
            f"/api/sample-dispatches/{smp['id']}",
            headers=arshad_hdr,
            json={
                "sample_returning_date": "2026-12-22",
                "receiving_factory_name": "Yindu Main Unit",
                "sample_received_by": "Afzal",
                "remark_2": "Returned intact",
            },
        )
        self.assertEqual(r_up.status_code, 200, r_up.text)
        self.assertEqual(r_up.json()["sample"]["sample_returning_date"], "2026-12-22")
        self.assertGreaterEqual(len(r_up.json()["sample"]["history"]), 3)

        # Delete
        self.assertEqual(
            self.client.delete(f"/api/sample-dispatches/{smp['id']}", headers=arshad_hdr).status_code,
            200,
        )

    def test_15_order_tracing_statuses_follow_ups_and_client_dispatch(self) -> None:
        aarti_hdr = self._login_as("aarti")
        arshad_hdr = self._login_as("arshad")
        simran_hdr = self._login_as("simran")

        # Verify all 14 order statuses exist
        r_st = self.client.get("/api/order-statuses", headers=aarti_hdr)
        self.assertEqual(r_st.status_code, 200)
        statuses = r_st.json()["statuses"]
        self.assertEqual(len(statuses), 14)
        for s in (
            "Order Placed", "Order Confirmed", "In Production", "Production Pending",
            "Awaiting Material", "Sample Pending", "Sample Approved", "Ready for Dispatch",
            "Partially Dispatched", "Dispatched to Client", "Delivered", "Completed",
            "On Hold", "Cancelled",
        ):
            self.assertIn(s, statuses)

        # Aarti creates order with factory, rate, completion date, assigned employee
        r_o = self.client.post(
            "/api/orders",
            headers=aarti_hdr,
            json={
                "model_no": "400",
                "customer": "Royal Couture",
                "factory_name": "Surat Craft Unit",
                "required_qty": 20,
                "unit": "pcs",
                "order_rate": 150,
                "order_date": "2026-12-19",
                "expected_completion_date": "2026-12-26",
                "delivery_date": "2026-12-28",
                "assigned_employee": "Aarti",
                "status": "In Production",
                "notes": "Urgent wedding order",
            },
        )
        self.assertEqual(r_o.status_code, 201, r_o.text)
        order = r_o.json()["order"]
        self.assertEqual(order["total_value"], 3000.0)
        self.assertEqual(order["status"], "In Production")

        # Multiple follow-ups from Aarti & Arshad preserved (never overwritten)
        r_fu1 = self.client.post(
            f"/api/orders/{order['order_code']}/follow-ups",
            headers=aarti_hdr,
            json={
                "follow_up_date": "2026-12-20",
                "contact": "Ramesh +91-999",
                "details": "Embroidery frames started",
                "current_progress": "25%",
                "pending_work": "15 pcs left",
                "next_follow_up_date": "2026-12-22",
            },
        )
        self.assertEqual(r_fu1.status_code, 201, r_fu1.text)

        r_fu2 = self.client.post(
            f"/api/orders/{order['order_code']}/follow-ups",
            headers=arshad_hdr,
            json={
                "follow_up_date": "2026-12-22",
                "contact": "Ramesh +91-999",
                "details": "Sample approved by client",
                "current_progress": "60%",
                "pending_work": "Finishing",
                "status": "Sample Approved",
            },
        )
        self.assertEqual(r_fu2.status_code, 201, r_fu2.text)
        self.assertEqual(r_fu2.json()["order_status"], "Sample Approved")

        # Simran records partial dispatch -> status becomes Partially Dispatched
        r_d1 = self.client.post(
            "/api/dispatches",
            headers=simran_hdr,
            json={"order_code": order["order_code"], "qty": 8, "dispatch_date": "2026-12-25", "note": "First lot"},
        )
        self.assertEqual(r_d1.status_code, 201, r_d1.text)

        r_tr = self.client.get(f"/api/order-tracing?order_code={order['order_code']}", headers=simran_hdr)
        self.assertEqual(r_tr.status_code, 200)
        item = r_tr.json()["items"][0]
        self.assertEqual(item["follow_up_count"], 2)
        self.assertEqual(item["dispatched_qty"], 8.0)
        self.assertEqual(item["remaining_qty"], 12.0)
        self.assertEqual(item["status"], "Partially Dispatched")

        # Simran dispatches remaining 12 -> status becomes Dispatched to Client
        r_d2 = self.client.post(
            "/api/dispatches",
            headers=simran_hdr,
            json={"order_code": order["order_code"], "qty": 12, "dispatch_date": "2026-12-27", "note": "Final lot"},
        )
        self.assertEqual(r_d2.status_code, 201, r_d2.text)
        r_tr2 = self.client.get(f"/api/order-tracing?order_code={order['order_code']}", headers=simran_hdr)
        self.assertEqual(r_tr2.json()["items"][0]["status"], "Dispatched to Client")

    def test_16_pricing_management_units_auto_total_and_history(self) -> None:
        sikandar_hdr = self._login_as("sikandar")
        arshad_hdr = self._login_as("arshad")

        # Sample head cannot access Pricing Management
        self.assertEqual(self.client.get("/api/pricing", headers=arshad_hdr).status_code, 403)

        r_list0 = self.client.get("/api/pricing", headers=sikandar_hdr)
        self.assertEqual(r_list0.status_code, 200)
        units = r_list0.json()["units"]
        self.assertEqual(len(units), 10)
        for u in (
            "Per Piece", "Per Metre", "Per Pair", "Per Set", "Per Kilogram",
            "Per Gram", "Per Roll", "Per Yard", "Per Dozen", "Custom Units",
        ):
            self.assertIn(u, units)

        # Custom pricing column
        r_cf = self.client.put(
            "/api/custom-fields/pricing_records",
            headers=sikandar_hdr,
            json={"columns": [{"label": "GST %", "type": "number"}]},
        )
        self.assertEqual(r_cf.status_code, 200)

        # Create pricing entry with auto total (rate * qty)
        r_p = self.client.post(
            "/api/pricing",
            headers=sikandar_hdr,
            json={
                "model_no": "400",
                "rate": 125.5,
                "quantity": 10,
                "factory_name": "Jaipur Zari Works",
                "work_type": "3D Floral Work",
                "price_date": "2026-12-19",
                "unit": "Per Metre",
                "remarks": "Initial quote",
                "extra_cols": {"gst": 5},
            },
        )
        self.assertEqual(r_p.status_code, 201, r_p.text)
        prc = r_p.json()["pricing"]
        self.assertEqual(prc["total_amount"], 1255.0)
        self.assertEqual(len(prc["history"]), 1)

        # Update price -> recalculates total & records history
        r_up = self.client.patch(
            f"/api/pricing/{prc['id']}",
            headers=sikandar_hdr,
            json={"rate": 140, "quantity": 12, "unit": "Custom Units", "custom_unit": "Per Panel"},
        )
        self.assertEqual(r_up.status_code, 200, r_up.text)
        up = r_up.json()["pricing"]
        self.assertEqual(up["total_amount"], 1680.0)
        self.assertEqual(up["effective_unit"], "Per Panel")
        self.assertEqual(len(up["history"]), 2)
        self.assertEqual(up["history"][1]["prev_rate"], 125.5)

        self.assertEqual(
            self.client.delete(f"/api/pricing/{prc['id']}", headers=sikandar_hdr).status_code,
            200,
        )

    def test_17_costing_papers_multipage_versions_and_cascade_rename(self) -> None:
        sikandar_hdr = self._login_as("sikandar")
        simran_hdr = self._login_as("simran")

        # Client dispatch cannot view costing papers
        self.assertEqual(
            self.client.get("/api/models/400/costing-papers", headers=simran_hdr).status_code,
            403,
        )

        # Multi-page upload (PDF + PNG)
        r_up = self.client.post(
            "/api/models/400/costing-papers",
            headers=sikandar_hdr,
            data={"title": "Main Costing Sheet", "notes": "2-page initial"},
            files=[
                ("files", ("sheet1.pdf", b"%PDF-1.4\n%fake\n", "application/pdf")),
                ("files", ("sheet2.png", _png_bytes((200, 100, 50)), "image/png")),
            ],
        )
        self.assertEqual(r_up.status_code, 201, r_up.text)
        paper = r_up.json()["paper"]
        self.assertEqual(paper["page_count"], 2)
        self.assertEqual(paper["version"], 1)

        # Add page -> v2 keeps v1 in version_history
        r_add = self.client.post(
            f"/api/costing-papers/{paper['id']}/pages",
            headers=sikandar_hdr,
            files=[("files", ("sheet3.jpg", _png_bytes((50, 180, 90)), "image/jpeg"))],
        )
        self.assertEqual(r_add.status_code, 200, r_add.text)
        self.assertEqual(r_add.json()["paper"]["page_count"], 3)
        self.assertEqual(r_add.json()["paper"]["version"], 2)
        self.assertEqual(len(r_add.json()["paper"]["version_history"]), 1)

        # Replace -> v3 keeps v1 and v2
        r_rep = self.client.put(
            f"/api/costing-papers/{paper['id']}",
            headers=sikandar_hdr,
            data={"title": "Revised Costing Sheet"},
            files=[("files", ("final.pdf", b"%PDF-1.4\n%revised\n", "application/pdf"))],
        )
        self.assertEqual(r_rep.status_code, 200, r_rep.text)
        rep = r_rep.json()["paper"]
        self.assertEqual(rep["page_count"], 1)
        self.assertEqual(rep["version"], 3)
        self.assertEqual(len(rep["version_history"]), 2)

        # Serve current file & previous v1 file
        self.assertEqual(
            self.client.get(f"/api/costing-papers/{paper['id']}/file/0?download=true", headers=sikandar_hdr).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(f"/api/costing-papers/{paper['id']}/file/0?version=1", headers=sikandar_hdr).status_code,
            200,
        )
        # Unauthorized role blocked from serving file
        self.assertEqual(
            self.client.get(f"/api/costing-papers/{paper['id']}/file/0", headers=simran_hdr).status_code,
            403,
        )

        # Rename model '400' -> '400-FINAL' and verify costing paper model_no cascades
        r_ren = self.client.patch(
            "/api/models/400",
            headers=self.owner_headers,
            json={"model_no": "400-FINAL"},
        )
        self.assertEqual(r_ren.status_code, 200, r_ren.text)
        r_after = self.client.get("/api/models/400-FINAL/costing-papers", headers=sikandar_hdr)
        self.assertEqual(r_after.status_code, 200, r_after.text)
        self.assertEqual(r_after.json()["items"][0]["model_no"], "400-FINAL")

        # Cleanup
        self.assertEqual(
            self.client.delete(f"/api/costing-papers/{paper['id']}", headers=sikandar_hdr).status_code,
            200,
        )


if __name__ == "__main__":
    unittest.main()
