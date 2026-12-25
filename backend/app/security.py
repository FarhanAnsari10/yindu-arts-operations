"""Authentication, authorization (RBAC), TOTP 2FA (Google Authenticator), and security utilities."""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import struct
import threading
import time
import urllib.parse
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import bcrypt
from cryptography.fernet import Fernet, InvalidToken

try:
    import qrcode
except Exception:
    qrcode = None  # type: ignore[assignment]

SESSION_COOKIE_NAME = "yindu_session"
CSRF_COOKIE_NAME = "yindu_csrf"

ACCESS_TOKEN_TTL_SECONDS = int(os.getenv("ACCESS_TOKEN_TTL_SECONDS", str(12 * 3600)))
CHALLENGE_TOKEN_TTL_SECONDS = int(os.getenv("CHALLENGE_TOKEN_TTL_SECONDS", "300"))
TOTP_ISSUER = os.getenv("TOTP_ISSUER", "Yindu Arts Ygr").strip() or "Yindu Arts Ygr"
MAX_FAILED_ATTEMPTS = int(os.getenv("AUTH_MAX_FAILED_ATTEMPTS", "5"))
LOCKOUT_MINUTES = int(os.getenv("AUTH_LOCKOUT_MINUTES", "15"))

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    "owner": frozenset(
        {
            "catalogue:write",
            "catalogue:delete",
            "orders:write",
            "orders:followup",
            "dispatch:write",
            "samples:write",
            "pricing:read",
            "pricing:write",
            "costing_papers:read",
            "costing_papers:write",
            "excel:import",
            "allocations:approve",
            "recycle_bin:read",
            "recycle_bin:restore",
            "recycle_bin:delete_permanent",
            "users:manage",
            "settings:manage",
            "reports:export",
        }
    ),
    "admin": frozenset(
        {
            "catalogue:write",
            "orders:write",
            "orders:followup",
            "dispatch:write",
            "samples:write",
            "pricing:read",
            "pricing:write",
            "costing_papers:read",
            "costing_papers:write",
            "excel:import",
            "recycle_bin:read",
            "recycle_bin:restore",
            "reports:export",
        }
    ),
    "sample_head": frozenset(
        {
            "catalogue:write",
            "samples:write",
            "orders:followup",
            "costing_papers:read",
        }
    ),
    "order_manager": frozenset(
        {
            "catalogue:write",
            "orders:write",
            "orders:followup",
            "costing_papers:read",
            "reports:export",
        }
    ),
    "accounts_head": frozenset(
        {
            "pricing:read",
            "pricing:write",
            "costing_papers:read",
            "costing_papers:write",
            "reports:export",
        }
    ),
    "client_dispatch": frozenset(
        {
            "dispatch:write",
            "orders:followup",
        }
    ),
    "employee": frozenset({"catalogue:write", "costing_papers:read"}),
}

VALID_ROLES = frozenset(ROLE_PERMISSIONS.keys())
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,47}$")
_BACKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

# Precompute a dummy hash so unknown-username checks spend similar CPU time.
_DUMMY_BCRYPT_HASH = bcrypt.hashpw(b"yindu-dummy-timing-guard", bcrypt.gensalt(rounds=12)).decode("utf-8")

_secret_lock = threading.Lock()
_cached_secret: bytes | None = None


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64u_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def get_master_secret(storage_root: Path) -> bytes:
    """Return the master HMAC/encryption secret from env or a persisted local keyfile."""
    global _cached_secret
    env_val = (os.getenv("AUTH_SECRET_KEY") or os.getenv("JWT_SECRET") or "").strip()
    if env_val:
        return env_val.encode("utf-8")

    with _secret_lock:
        if _cached_secret is not None:
            return _cached_secret
        key_file = storage_root / ".auth_secret"
        if key_file.exists():
            raw = key_file.read_text(encoding="utf-8").strip()
            if len(raw) >= 32:
                _cached_secret = raw.encode("utf-8")
                return _cached_secret
        storage_root.mkdir(parents=True, exist_ok=True)
        generated = secrets.token_urlsafe(48)
        key_file.write_text(generated, encoding="utf-8")
        try:
            os.chmod(key_file, 0o600)
        except OSError:
            pass
        _cached_secret = generated.encode("utf-8")
        return _cached_secret


def _derive_subkey(master: bytes, purpose: bytes) -> bytes:
    return hmac.new(master, purpose, hashlib.sha256).digest()


def get_jwt_key(storage_root: Path) -> bytes:
    return _derive_subkey(get_master_secret(storage_root), b"yindu-jwt-hs256-v1")


def _get_fernet(storage_root: Path) -> Fernet:
    subkey = _derive_subkey(get_master_secret(storage_root), b"yindu-totp-fernet-v1")
    return Fernet(base64.urlsafe_b64encode(subkey))


def encrypt_secret(plaintext: str, storage_root: Path) -> str:
    if not plaintext:
        return ""
    return _get_fernet(storage_root).encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt_secret(ciphertext: str, storage_root: Path) -> str:
    if not ciphertext:
        return ""
    try:
        return _get_fernet(storage_root).decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    if not password or not password_hash:
        bcrypt.checkpw(b"invalid", _DUMMY_BCRYPT_HASH.encode("utf-8"))
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


def dummy_password_check() -> None:
    try:
        bcrypt.checkpw(b"timing-guard", _DUMMY_BCRYPT_HASH.encode("utf-8"))
    except Exception:
        pass


def validate_password_strength(password: str) -> str | None:
    if not password or len(password) < 8:
        return "Password must be at least 8 characters long."
    if len(password) > 128:
        return "Password must be 128 characters or fewer."
    if len(password) < 12:
        has_letter = any(c.isalpha() for c in password)
        has_digit = any(c.isdigit() for c in password)
        if not (has_letter and has_digit):
            return "Use at least 8 characters with both letters and numbers (or a 12+ character passphrase)."
    return None


def create_jwt(claims: dict[str, Any], key: bytes, ttl_seconds: int) -> str:
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        **claims,
        "iat": now,
        "exp": now + ttl_seconds,
    }
    header_b64 = _b64u_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    payload_b64 = _b64u_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    sig = hmac.new(key, signing_input, hashlib.sha256).digest()
    return f"{header_b64}.{payload_b64}.{_b64u_encode(sig)}"


def decode_jwt(token: str, key: bytes, expected_purpose: str) -> dict[str, Any] | None:
    if not token or token.count(".") != 2:
        return None
    try:
        header_b64, payload_b64, sig_b64 = token.split(".", 2)
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = hmac.new(key, signing_input, hashlib.sha256).digest()
        supplied_sig = _b64u_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, supplied_sig):
            return None
        header = json.loads(_b64u_decode(header_b64).decode("utf-8"))
        if header.get("alg") != "HS256" or header.get("typ") != "JWT":
            return None
        payload = json.loads(_b64u_decode(payload_b64).decode("utf-8"))
        if not isinstance(payload, dict):
            return None
        now = int(time.time())
        exp = int(payload.get("exp", 0))
        if exp <= now:
            return None
        if payload.get("purpose") != expected_purpose:
            return None
        return payload
    except Exception:
        return None


# --- TOTP (RFC 6238, SHA-1, 6 digits, 30s period — standard Google Authenticator) ---

def generate_totp_secret() -> str:
    """Generate a 160-bit Base32 secret compatible with Google Authenticator."""
    raw = secrets.token_bytes(20)
    return base64.b32encode(raw).decode("ascii").rstrip("=")


def _decode_base32(secret: str) -> bytes:
    cleaned = re.sub(r"[\s=-]+", "", (secret or "").upper())
    padding = "=" * (-len(cleaned) % 8)
    return base64.b32decode(cleaned + padding, casefold=True)


def totp_code_at(secret: str, step: int, digits: int = 6) -> str:
    key = _decode_base32(secret)
    msg = struct.pack(">Q", step)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % (10**digits)
    return f"{code_int:0{digits}d}"


def verify_totp_code(
    secret: str,
    code: str,
    last_step: int = 0,
    window: int = 1,
    now_ts: float | None = None,
) -> tuple[bool, int]:
    """Verify a 6-digit TOTP code with +/- window tolerance and replay protection."""
    cleaned = re.sub(r"[\s-]+", "", code or "")
    if not re.fullmatch(r"\d{6}", cleaned):
        return False, 0
    ts = time.time() if now_ts is None else now_ts
    current_step = int(ts // 30)
    for offset in range(-window, window + 1):
        step = current_step + offset
        if step <= 0:
            continue
        expected = totp_code_at(secret, step)
        if hmac.compare_digest(cleaned, expected):
            if step <= (last_step or 0):
                return False, 0
            return True, step
    return False, 0


def build_otpauth_uri(secret: str, account_name: str, issuer: str = TOTP_ISSUER) -> str:
    label = urllib.parse.quote(f"{issuer}:{account_name}", safe=":")
    params = urllib.parse.urlencode(
        {
            "secret": secret,
            "issuer": issuer,
            "algorithm": "SHA1",
            "digits": "6",
            "period": "30",
        }
    )
    return f"otpauth://totp/{label}?{params}"


def make_totp_qr_data_url(otpauth_uri: str) -> str:
    if qrcode is None:
        return ""
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=8, border=3)
    qr.add_data(otpauth_uri)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#0f172a", back_color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


# --- Single-use recovery backup codes ---

def _hash_backup_code(normalized_code: str, salt: str) -> str:
    dk = hashlib.pbkdf2_hmac("sha256", normalized_code.encode("utf-8"), salt.encode("ascii"), 100_000)
    return f"{salt}${dk.hex()}"


def generate_backup_codes(count: int = 8) -> tuple[list[str], list[str]]:
    """Return (plaintext_display_codes, hashed_records)."""
    plaintext: list[str] = []
    hashed: list[str] = []
    for _ in range(count):
        part1 = "".join(secrets.choice(_BACKUP_ALPHABET) for _ in range(4))
        part2 = "".join(secrets.choice(_BACKUP_ALPHABET) for _ in range(4))
        display = f"{part1}-{part2}"
        norm = f"{part1}{part2}"
        salt = secrets.token_hex(8)
        plaintext.append(display)
        hashed.append(_hash_backup_code(norm, salt))
    return plaintext, hashed


def verify_and_consume_backup_code(code: str, hashes_json: str) -> tuple[bool, str]:
    norm = re.sub(r"[\s-]+", "", (code or "").upper())
    if len(norm) != 8 or not norm.isalnum():
        return False, hashes_json
    try:
        records = json.loads(hashes_json or "[]")
        if not isinstance(records, list):
            return False, hashes_json
    except Exception:
        return False, hashes_json

    for idx, entry in enumerate(records):
        if not isinstance(entry, str) or "$" not in entry:
            continue
        salt, _ = entry.split("$", 1)
        candidate = _hash_backup_code(norm, salt)
        if hmac.compare_digest(candidate, entry):
            remaining = [*records[:idx], *records[idx + 1 :]]
            return True, json.dumps(remaining)
    return False, hashes_json


def count_backup_codes(hashes_json: str) -> int:
    try:
        parsed = json.loads(hashes_json or "[]")
        return len(parsed) if isinstance(parsed, list) else 0
    except Exception:
        return 0


# --- Sliding-window rate limiter ---

class RateLimiter:
    def __init__(self, max_attempts: int = 20, window_seconds: int = 300) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check_and_record(self, key: str) -> tuple[bool, int]:
        """Return (allowed, retry_after_seconds)."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._hits[key]
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= self.max_attempts:
                retry_after = max(1, int(self.window_seconds - (now - q[0])))
                return False, retry_after
            q.append(now)
            return True, 0


def sanitize_excel_cell(value: Any) -> Any:
    """Prevent spreadsheet formula injection when exporting untrusted text to XLSX."""
    if not isinstance(value, str):
        return value
    if value and value[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value
    return value


def role_permissions(role: str) -> list[str]:
    return sorted(ROLE_PERMISSIONS.get(role, frozenset()))


def has_permission(role: str, permission: str) -> bool:
    return permission in ROLE_PERMISSIONS.get(role, frozenset())


def utcnow() -> datetime:
    return datetime.now(timezone.utc)
