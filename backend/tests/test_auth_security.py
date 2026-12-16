"""End-to-end tests for authentication, Google Authenticator TOTP 2FA, RBAC, and security hardening."""
from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

import unittest

# Configure isolated DB & storage before importing app modules.
_TMP_DIR = tempfile.TemporaryDirectory()
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'test_yindu.db'}"
os.environ["STORAGE_DIR"] = str(Path(_TMP_DIR.name) / "storage")
os.environ["WARMUP_AI_ON_BOOT"] = "false"
os.environ["EMBED_ON_UPLOAD"] = "false"
os.environ["CLOUDINARY_URL"] = ""
os.environ["CLOUDINARY_CLOUD_NAME"] = ""
os.environ["CLOUDINARY_API_KEY"] = ""
os.environ["CLOUDINARY_API_SECRET"] = ""
os.environ["AUTH_MAX_FAILED_ATTEMPTS"] = "3"
os.environ["BOOTSTRAP_DEFAULT_PASSWORD"] = "TestOwner@2026"

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.security import sanitize_excel_cell, totp_code_at  # noqa: E402


class AuthAndSecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client_cm = TestClient(app)
        cls.client = cls.client_cm.__enter__()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.client_cm.__exit__(None, None, None)
        _TMP_DIR.cleanup()

    def _fresh_client(self, with_csrf_header: bool = True) -> TestClient:
        headers = {"X-Requested-With": "fetch"} if with_csrf_header else {}
        return TestClient(app, headers=headers)

    def test_unauthenticated_endpoints_blocked_and_security_headers(self) -> None:
        r_health = self.client.get("/api/health")
        self.assertEqual(r_health.status_code, 200)
        self.assertNotIn("storage_dir", r_health.json())
        self.assertEqual(r_health.headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(r_health.headers.get("x-frame-options"), "DENY")

        for path in ("/api/models", "/api/users", "/api/auth/me", "/api/excel/records", "/storage/photos/nonexistent.jpg"):
            r = self.client.get(path)
            self.assertEqual(r.status_code, 401, f"Expected 401 for unauthenticated {path}, got {r.status_code}")

    def test_login_and_rbac_enforcement(self) -> None:
        # Employee login
        emp = self._fresh_client()
        r = emp.post("/api/auth/login", json={"username": "anita", "password": "TestOwner@2026"})
        self.assertEqual(r.status_code, 200)
        data = r.json()
        self.assertFalse(data["requires_2fa"])
        self.assertEqual(data["user"]["role"], "employee")
        self.assertTrue(data["user"]["must_change_password"])

        # Employee cannot manage users, import excel, export reports, or delete models
        self.assertEqual(emp.post("/api/users", json={"name": "X", "username": "x1", "password": "Password1"}).status_code, 403)
        self.assertEqual(emp.get("/api/audit-logs").status_code, 403)
        self.assertEqual(emp.delete("/api/models/YN-100").status_code, 403)
        self.assertEqual(emp.get("/api/models/export").status_code, 403)

        # Employee CAN view models
        self.assertEqual(emp.get("/api/models").status_code, 200)

        # Owner login
        owner = self._fresh_client()
        r_own = owner.post("/api/auth/login", json={"username": "afzal", "password": "TestOwner@2026"})
        self.assertEqual(r_own.status_code, 200)
        self.assertEqual(r_own.json()["user"]["role"], "owner")
        self.assertEqual(owner.get("/api/audit-logs").status_code, 200)

    def test_change_password_and_session_invalidation(self) -> None:
        c1 = self._fresh_client()
        r1 = c1.post("/api/auth/login", json={"username": "karan", "password": "TestOwner@2026"})
        self.assertEqual(r1.status_code, 200)
        token1 = r1.json()["access_token"]

        c2 = self._fresh_client()
        r2 = c2.post("/api/auth/login", json={"username": "karan", "password": "TestOwner@2026"})
        self.assertEqual(r2.status_code, 200)

        # Weak password rejected
        r_weak = c1.post(
            "/api/auth/change-password",
            json={"current_password": "TestOwner@2026", "new_password": "short"},
        )
        self.assertEqual(r_weak.status_code, 422)

        # Strong password accepted; old session c2 and old token1 invalidated
        r_ok = c1.post(
            "/api/auth/change-password",
            json={"current_password": "TestOwner@2026", "new_password": "KaranStrong99"},
        )
        self.assertEqual(r_ok.status_code, 200)
        self.assertFalse(r_ok.json()["user"]["must_change_password"])

        self.assertEqual(c1.get("/api/auth/me").status_code, 200)
        self.assertEqual(c2.get("/api/auth/me").status_code, 401)
        self.assertEqual(
            self._fresh_client().get("/api/auth/me", headers={"Authorization": f"Bearer {token1}"}).status_code,
            401,
        )

    def test_google_authenticator_totp_2fa_full_lifecycle(self) -> None:
        c = self._fresh_client()
        r = c.post("/api/auth/login", json={"username": "vikram", "password": "TestOwner@2026"})
        self.assertEqual(r.status_code, 200)

        # Step 1: Setup 2FA
        setup_res = c.post("/api/auth/2fa/setup")
        self.assertEqual(setup_res.status_code, 200)
        setup_data = setup_res.json()
        secret = setup_data["secret"]
        self.assertTrue(setup_data["otpauth_uri"].startswith("otpauth://totp/"))
        self.assertTrue(setup_data["qr_data_url"].startswith("data:image/png;base64,"))

        # Wrong code fails
        bad_en = c.post("/api/auth/2fa/enable", json={"current_password": "TestOwner@2026", "code": "000000"})
        self.assertEqual(bad_en.status_code, 400)

        # Valid TOTP enables 2FA and returns 8 backup codes
        step = int(time.time() // 30)
        code_prev = totp_code_at(secret, step - 1)
        en_res = c.post("/api/auth/2fa/enable", json={"current_password": "TestOwner@2026", "code": code_prev})
        self.assertEqual(en_res.status_code, 200)
        backup_codes = en_res.json()["backup_codes"]
        self.assertEqual(len(backup_codes), 8)
        self.assertTrue(en_res.json()["user"]["totp_enabled"])

        # Logout and login again -> requires 2FA challenge
        c.post("/api/auth/logout")
        c2 = self._fresh_client()
        login_res = c2.post("/api/auth/login", json={"username": "vikram", "password": "TestOwner@2026"})
        self.assertEqual(login_res.status_code, 200)
        self.assertTrue(login_res.json()["requires_2fa"])
        challenge = login_res.json()["challenge_token"]
        # Cannot access protected endpoints with challenge token alone
        self.assertEqual(c2.get("/api/auth/me").status_code, 401)
        self.assertEqual(
            c2.get("/api/auth/me", headers={"Authorization": f"Bearer {challenge}"}).status_code,
            401,
        )

        # Replay of older/same step code (step - 1) must be rejected!
        replay_res = c2.post("/api/auth/login/2fa", json={"challenge_token": challenge, "code": code_prev})
        self.assertEqual(replay_res.status_code, 401)

        # Current step code succeeds
        code_now = totp_code_at(secret, step)
        ok_2fa = c2.post("/api/auth/login/2fa", json={"challenge_token": challenge, "code": code_now})
        self.assertEqual(ok_2fa.status_code, 200)
        self.assertEqual(ok_2fa.json()["user"]["username"], "vikram")
        self.assertEqual(c2.get("/api/auth/me").status_code, 200)

        # Backup code login works once and cannot be reused
        c3 = self._fresh_client()
        l3 = c3.post("/api/auth/login", json={"username": "vikram", "password": "TestOwner@2026"}).json()
        bc = backup_codes[0]
        ok_bc = c3.post("/api/auth/login/2fa", json={"challenge_token": l3["challenge_token"], "code": bc})
        self.assertEqual(ok_bc.status_code, 200)
        self.assertTrue(ok_bc.json()["used_backup_code"])
        self.assertEqual(ok_bc.json()["user"]["backup_codes_remaining"], 7)

        # Reusing same backup code fails
        c4 = self._fresh_client()
        l4 = c4.post("/api/auth/login", json={"username": "vikram", "password": "TestOwner@2026"}).json()
        bad_bc = c4.post("/api/auth/login/2fa", json={"challenge_token": l4["challenge_token"], "code": bc})
        self.assertEqual(bad_bc.status_code, 401)

        # Disable 2FA using another backup code
        dis = c2.post("/api/auth/2fa/disable", json={"current_password": "TestOwner@2026", "code": backup_codes[1]})
        self.assertEqual(dis.status_code, 200)
        self.assertFalse(dis.json()["enabled"])

    def test_account_lockout_and_owner_unlock(self) -> None:
        c = self._fresh_client()
        for _ in range(3):
            r = c.post("/api/auth/login", json={"username": "meena", "password": "WrongPassword1"})
            self.assertEqual(r.status_code, 401)

        # 4th attempt should be locked (423) even with right password
        r_locked = c.post("/api/auth/login", json={"username": "meena", "password": "TestOwner@2026"})
        self.assertEqual(r_locked.status_code, 423)

        # Owner unlocks meena
        owner = self._fresh_client()
        owner.post("/api/auth/login", json={"username": "afzal", "password": "TestOwner@2026"})
        u_res = owner.patch("/api/users/u-meena", json={"unlock": True})
        self.assertEqual(u_res.status_code, 200)
        self.assertFalse(u_res.json()["user"]["locked"])

        # Now meena can sign in
        r_ok = c.post("/api/auth/login", json={"username": "meena", "password": "TestOwner@2026"})
        self.assertEqual(r_ok.status_code, 200)

    def test_storage_path_traversal_and_excel_formula_sanitization(self) -> None:
        owner = self._fresh_client()
        owner.post("/api/auth/login", json={"username": "afzal", "password": "TestOwner@2026"})
        r_trav = owner.get("/storage/../.auth_secret")
        self.assertEqual(r_trav.status_code, 404)
        r_secret = owner.get("/storage/.auth_secret")
        self.assertEqual(r_secret.status_code, 404)

        self.assertEqual(sanitize_excel_cell("=CMD|'/C calc'!A0"), "'=CMD|'/C calc'!A0")
        self.assertEqual(sanitize_excel_cell("+SUM(A1)"), "'+SUM(A1)")
        self.assertEqual(sanitize_excel_cell("YN-4821"), "YN-4821")

    def test_cookie_csrf_protection(self) -> None:
        # Cookie-only client without X-CSRF-Token / X-Requested-With / Bearer must get 403 on mutations
        raw_client = self._fresh_client(with_csrf_header=False)
        r_login = raw_client.post("/api/auth/login", json={"username": "afzal", "password": "TestOwner@2026"})
        self.assertEqual(r_login.status_code, 200)
        r_get = raw_client.get("/api/auth/me")
        self.assertEqual(r_get.status_code, 200)
        r_mut = raw_client.post("/api/auth/2fa/setup")
        self.assertEqual(r_mut.status_code, 403)
        # With X-CSRF-Token matching yindu_csrf cookie, mutation succeeds
        csrf_tok = raw_client.cookies.get("yindu_csrf")
        self.assertTrue(csrf_tok)
        r_ok = raw_client.post("/api/auth/2fa/setup", headers={"X-CSRF-Token": csrf_tok})
        self.assertEqual(r_ok.status_code, 200)

    def test_model_qr_lookup_and_delete_cascade(self) -> None:
        import io
        from PIL import Image
        from app.db import Model, Photo, SessionLocal

        owner = self._fresh_client()
        self.assertEqual(owner.post("/api/auth/login", json={"username": "afzal", "password": "TestOwner@2026"}).status_code, 200)

        buf = io.BytesIO()
        Image.new("RGB", (32, 32), color=(234, 88, 12)).save(buf, format="PNG")
        buf.seek(0)

        r_create = owner.post(
            "/api/models",
            data={"model_no": "Z99", "name": "Test Delete", "category": "Zardozi", "cost": "500"},
            files={"photos": ("test.png", buf.getvalue(), "image/png")},
        )
        self.assertEqual(r_create.status_code, 201, r_create.text)
        created = r_create.json()["model"]
        qr_id = created["qr_id"]
        model_id = created["id"]

        # QR lookup works by QR ID and case-insensitive model number
        r_qr = owner.get(f"/api/qr/{qr_id.lower()}")
        self.assertEqual(r_qr.status_code, 200)
        self.assertEqual(r_qr.json()["model"]["model_no"], "Z99")

        r_no = owner.get("/api/qr/z99")
        self.assertEqual(r_no.status_code, 200)
        self.assertEqual(r_no.json()["model"]["qr_id"], qr_id)

        # Employee cannot delete
        emp = self._fresh_client()
        self.assertEqual(emp.post("/api/auth/login", json={"username": "anita", "password": "TestOwner@2026"}).status_code, 200)
        self.assertEqual(emp.delete("/api/models/Z99").status_code, 403)

        # Owner deletes model (case-insensitive) and Photo rows are also removed
        r_del = owner.delete("/api/models/z99")
        self.assertEqual(r_del.status_code, 200, r_del.text)
        self.assertEqual(r_del.json()["deleted"], "Z99")
        self.assertEqual(owner.get("/api/models/Z99").status_code, 404)
        self.assertEqual(owner.get(f"/api/qr/{qr_id}").status_code, 404)

        with SessionLocal() as db:
            self.assertIsNone(db.query(Model).filter(Model.id == model_id).first())
            self.assertEqual(db.query(Photo).filter(Photo.model_id == model_id).count(), 0)


if __name__ == "__main__":
    unittest.main()
