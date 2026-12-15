"""FastAPI authentication, 2FA (Google Authenticator TOTP), user management, and RBAC routes."""
from __future__ import annotations

import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from .db import AuditLog, User, UserSession, get_db
from .security import (
    ACCESS_TOKEN_TTL_SECONDS,
    CHALLENGE_TOKEN_TTL_SECONDS,
    CSRF_COOKIE_NAME,
    LOCKOUT_MINUTES,
    MAX_FAILED_ATTEMPTS,
    SESSION_COOKIE_NAME,
    TOTP_ISSUER,
    USERNAME_RE,
    VALID_ROLES,
    RateLimiter,
    build_otpauth_uri,
    count_backup_codes,
    create_jwt,
    decode_jwt,
    decrypt_secret,
    dummy_password_check,
    encrypt_secret,
    generate_backup_codes,
    generate_totp_secret,
    get_jwt_key,
    has_permission,
    hash_password,
    make_totp_qr_data_url,
    role_permissions,
    utcnow,
    validate_password_strength,
    verify_and_consume_backup_code,
    verify_password,
    verify_totp_code,
)

import os

router = APIRouter(tags=["auth"])

_storage_root: Path = Path("storage")
_login_limiter = RateLimiter(max_attempts=20, window_seconds=300)
_totp_limiter = RateLimiter(max_attempts=10, window_seconds=300)


def configure_auth(storage_root: Path) -> None:
    global _storage_root
    _storage_root = storage_root


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _cookie_secure(request: Request) -> bool:
    env = os.getenv("COOKIE_SECURE", "").strip().lower()
    if env in {"1", "true", "yes"}:
        return True
    if env in {"0", "false", "no"}:
        return False
    return request.url.scheme == "https"


def _set_auth_cookies(response: Response, request: Request, access_token: str) -> None:
    secure = _cookie_secure(request)
    csrf_token = secrets.token_urlsafe(24)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=access_token,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
        max_age=ACCESS_TOKEN_TTL_SECONDS,
    )
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=csrf_token,
        httponly=False,
        samesite="lax",
        secure=secure,
        path="/",
        max_age=ACCESS_TOKEN_TTL_SECONDS,
    )


def _clear_auth_cookies(response: Response, request: Request) -> None:
    secure = _cookie_secure(request)
    response.delete_cookie(SESSION_COOKIE_NAME, path="/", samesite="lax", secure=secure)
    response.delete_cookie(CSRF_COOKIE_NAME, path="/", samesite="lax", secure=secure)


def write_audit_log(
    db: Session,
    user: User | None,
    action: str,
    detail: str = "",
    ip_address: str = "",
    username: str = "",
) -> None:
    db.add(
        AuditLog(
            user_uid=user.uid if user else "",
            username=user.username if user else username,
            user_name=user.name if user else (username or "Anonymous"),
            role=user.role if user else "",
            action=action,
            detail=detail[:500],
            ip_address=ip_address[:64],
        )
    )


def user_dict(user: User, include_security: bool = True) -> dict[str, Any]:
    now = utcnow()
    locked_until = _as_utc(user.locked_until)
    is_locked = bool(locked_until and locked_until > now)
    base: dict[str, Any] = {
        "id": user.uid,
        "uid": user.uid,
        "username": user.username,
        "name": user.name,
        "email": user.email or "",
        "initials": user.initials or "".join(w[0] for w in user.name.split()[:2]).upper() or "U",
        "designation": user.designation or "",
        "tint": user.tint or "sage",
        "role": user.role,
        "active": bool(user.active),
        "totp_enabled": bool(user.totp_enabled),
        "locked": is_locked,
        "last_login_at": user.last_login_at.isoformat() if user.last_login_at else None,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }
    if include_security:
        base.update(
            {
                "must_change_password": bool(user.must_change_password),
                "totp_enrolled_at": user.totp_enrolled_at.isoformat() if user.totp_enrolled_at else None,
                "backup_codes_remaining": count_backup_codes(user.backup_codes_hash_json or "[]")
                if user.totp_enabled
                else 0,
                "permissions": role_permissions(user.role),
            }
        )
    return base


def _issue_session(db: Session, user: User, request: Request, response: Response) -> str:
    jti = uuid.uuid4().hex
    now = utcnow()
    expires_at = now + timedelta(seconds=ACCESS_TOKEN_TTL_SECONDS)
    ua = (request.headers.get("user-agent") or "")[:240]
    db.add(
        UserSession(
            jti=jti,
            user_id=user.id,
            revoked=False,
            ip_address=_client_ip(request),
            user_agent=ua,
            expires_at=expires_at,
        )
    )
    user.last_login_at = now
    user.failed_login_attempts = 0
    user.locked_until = None
    key = get_jwt_key(_storage_root)
    token = create_jwt(
        {
            "sub": user.uid,
            "role": user.role,
            "tv": user.token_version,
            "jti": jti,
            "purpose": "access",
        },
        key,
        ACCESS_TOKEN_TTL_SECONDS,
    )
    _set_auth_cookies(response, request, token)
    return token


def _extract_token_from_request(request: Request) -> tuple[str, bool]:
    """Return (token, from_cookie_only)."""
    auth_header = request.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        tok = auth_header[7:].strip()
        if tok:
            return tok, False
    cookie_tok = request.cookies.get(SESSION_COOKIE_NAME, "")
    if cookie_tok:
        return cookie_tok, True
    return "", False


def get_current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token, from_cookie_only = _extract_token_from_request(request)
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required")

    if from_cookie_only and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        csrf_cookie = request.cookies.get(CSRF_COOKIE_NAME, "")
        csrf_header = request.headers.get("x-csrf-token", "")
        has_custom_hdr = request.headers.get("x-requested-with", "") != ""
        if not ((csrf_cookie and csrf_header and secrets.compare_digest(csrf_cookie, csrf_header)) or has_custom_hdr):
            raise HTTPException(status_code=403, detail="CSRF verification failed")

    claims = decode_jwt(token, get_jwt_key(_storage_root), expected_purpose="access")
    if not claims:
        raise HTTPException(status_code=401, detail="Invalid or expired session")

    uid = str(claims.get("sub") or "")
    jti = str(claims.get("jti") or "")
    tv = claims.get("tv")
    user = db.query(User).filter(User.uid == uid).one_or_none()
    if user is None or not user.active or user.token_version != tv:
        raise HTTPException(status_code=401, detail="Session is no longer valid")

    session = db.query(UserSession).filter(UserSession.jti == jti, UserSession.user_id == user.id).one_or_none()
    now = utcnow()
    if session is None or session.revoked:
        raise HTTPException(status_code=401, detail="Session has been signed out")
    exp = _as_utc(session.expires_at)
    if exp is None or exp <= now:
        raise HTTPException(status_code=401, detail="Session expired")
    return user


def require_perm(permission: str):
    def _dep(user: User = Depends(get_current_user)) -> User:
        if not has_permission(user.role, permission):
            raise HTTPException(status_code=403, detail=f"Permission required: {permission}")
        return user

    return _dep


def _record_failed_attempt(db: Session, user: User, ip: str, reason: str) -> None:
    user.failed_login_attempts = int(user.failed_login_attempts or 0) + 1
    if user.failed_login_attempts >= MAX_FAILED_ATTEMPTS:
        user.locked_until = utcnow() + timedelta(minutes=LOCKOUT_MINUTES)
        write_audit_log(
            db,
            user,
            "Account locked",
            f"Locked for {LOCKOUT_MINUTES}m after {user.failed_login_attempts} failed attempts ({reason})",
            ip,
        )
    else:
        write_audit_log(db, user, "Sign-in failed", reason, ip)


@router.post("/api/auth/login")
def login(
    request: Request,
    response: Response,
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    ip = _client_ip(request)
    allowed, retry_after = _login_limiter.check_and_record(f"login:{ip}")
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Too many sign-in attempts. Please wait {retry_after} seconds and try again.",
        )

    username = str(payload.get("username") or "").strip().lower()
    password = str(payload.get("password") or "")
    if not username or not password:
        raise HTTPException(status_code=400, detail="Username and password are required")

    user = db.query(User).filter(User.username == username).one_or_none()
    if user is None:
        dummy_password_check()
        write_audit_log(db, None, "Sign-in failed", "Unknown username", ip, username=username)
        db.commit()
        raise HTTPException(status_code=401, detail="Invalid username or password")

    now = utcnow()
    locked_until = _as_utc(user.locked_until)
    if locked_until and locked_until > now:
        mins_left = max(1, int((locked_until - now).total_seconds() // 60) + 1)
        dummy_password_check()
        write_audit_log(db, user, "Sign-in blocked", "Account temporarily locked", ip)
        db.commit()
        raise HTTPException(
            status_code=423,
            detail=f"Account temporarily locked due to failed attempts. Try again in {mins_left} minute(s) or ask the owner to unlock it.",
        )

    if not user.active:
        dummy_password_check()
        write_audit_log(db, user, "Sign-in blocked", "Inactive account", ip)
        db.commit()
        raise HTTPException(status_code=403, detail="This account has been deactivated.")

    if not verify_password(password, user.password_hash):
        _record_failed_attempt(db, user, ip, "Invalid password")
        db.commit()
        raise HTTPException(status_code=401, detail="Invalid username or password")

    if user.totp_enabled:
        challenge_token = create_jwt(
            {
                "sub": user.uid,
                "tv": user.token_version,
                "purpose": "2fa_challenge",
            },
            get_jwt_key(_storage_root),
            CHALLENGE_TOKEN_TTL_SECONDS,
        )
        write_audit_log(db, user, "2FA challenge issued", "Password verified; awaiting Google Authenticator code", ip)
        db.commit()
        return {
            "requires_2fa": True,
            "challenge_token": challenge_token,
            "methods": ["totp", "backup_code"],
            "user_hint": {"name": user.name, "username": user.username},
        }

    access_token = _issue_session(db, user, request, response)
    write_audit_log(db, user, "Signed in", f"Password authentication ({user.role})", ip)
    db.commit()
    return {
        "requires_2fa": False,
        "access_token": access_token,
        "token_type": "bearer",
        "user": user_dict(user),
    }


@router.post("/api/auth/login/2fa")
def verify_login_2fa(
    request: Request,
    response: Response,
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    ip = _client_ip(request)
    allowed, retry_after = _totp_limiter.check_and_record(f"2fa:{ip}")
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Too many 2FA attempts. Please wait {retry_after} seconds and try again.",
        )

    challenge_token = str(payload.get("challenge_token") or "").strip()
    code = str(payload.get("code") or "").strip()
    if not challenge_token or not code:
        raise HTTPException(status_code=400, detail="Verification code is required")

    claims = decode_jwt(challenge_token, get_jwt_key(_storage_root), expected_purpose="2fa_challenge")
    if not claims:
        raise HTTPException(status_code=401, detail="2FA challenge expired. Please sign in again.")

    user = db.query(User).filter(User.uid == str(claims.get("sub") or "")).one_or_none()
    if user is None or not user.active or user.token_version != claims.get("tv"):
        raise HTTPException(status_code=401, detail="2FA challenge is no longer valid")

    now = utcnow()
    locked_until = _as_utc(user.locked_until)
    if locked_until and locked_until > now:
        raise HTTPException(status_code=423, detail="Account temporarily locked. Try again later.")

    if not user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is not enabled on this account")

    secret = decrypt_secret(user.totp_secret_enc or "", _storage_root)
    if not secret:
        raise HTTPException(status_code=500, detail="2FA configuration error; ask the owner to reset 2FA")

    totp_ok, matched_step = verify_totp_code(secret, code, last_step=user.last_totp_step or 0, window=1)
    used_backup = False
    if totp_ok:
        user.last_totp_step = matched_step
    else:
        backup_ok, updated_hashes = verify_and_consume_backup_code(code, user.backup_codes_hash_json or "[]")
        if backup_ok:
            used_backup = True
            user.backup_codes_hash_json = updated_hashes
        else:
            _record_failed_attempt(db, user, ip, "Invalid 2FA code")
            db.commit()
            raise HTTPException(status_code=401, detail="Invalid authenticator or recovery code")

    access_token = _issue_session(db, user, request, response)
    method_label = "recovery backup code" if used_backup else "Google Authenticator TOTP"
    write_audit_log(db, user, "Signed in (2FA)", f"Verified via {method_label}", ip)
    db.commit()
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "used_backup_code": used_backup,
        "user": user_dict(user),
    }


@router.post("/api/auth/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    token, _ = _extract_token_from_request(request)
    if token:
        claims = decode_jwt(token, get_jwt_key(_storage_root), expected_purpose="access")
        if claims and claims.get("jti"):
            session = db.query(UserSession).filter(UserSession.jti == str(claims["jti"])).one_or_none()
            if session is not None:
                session.revoked = True
                user = db.query(User).filter(User.id == session.user_id).one_or_none()
                write_audit_log(db, user, "Signed out", "Session closed", _client_ip(request))
                db.commit()
    _clear_auth_cookies(response, request)
    return {"ok": True}


@router.post("/api/auth/logout-all")
def logout_all(
    request: Request,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    user.token_version = int(user.token_version or 1) + 1
    db.query(UserSession).filter(UserSession.user_id == user.id, UserSession.revoked.is_(False)).update(
        {"revoked": True}, synchronize_session=False
    )
    write_audit_log(db, user, "Signed out all devices", "All active sessions revoked", _client_ip(request))
    db.commit()
    _clear_auth_cookies(response, request)
    return {"ok": True}


@router.get("/api/auth/me")
def get_me(user: User = Depends(get_current_user)) -> dict[str, Any]:
    return {"user": user_dict(user)}


@router.post("/api/auth/change-password")
def change_password(
    request: Request,
    response: Response,
    payload: dict[str, Any] = Body(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    current_password = str(payload.get("current_password") or "")
    new_password = str(payload.get("new_password") or "")
    if not verify_password(current_password, user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    if current_password == new_password:
        raise HTTPException(status_code=422, detail="New password must be different from your current password")
    err = validate_password_strength(new_password)
    if err:
        raise HTTPException(status_code=422, detail=err)

    user.password_hash = hash_password(new_password)
    user.must_change_password = False
    user.token_version = int(user.token_version or 1) + 1
    db.query(UserSession).filter(UserSession.user_id == user.id, UserSession.revoked.is_(False)).update(
        {"revoked": True}, synchronize_session=False
    )
    access_token = _issue_session(db, user, request, response)
    write_audit_log(db, user, "Password changed", "Password updated and prior sessions revoked", _client_ip(request))
    db.commit()
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user": user_dict(user),
    }


@router.post("/api/auth/2fa/setup")
def setup_2fa(
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if user.totp_enabled:
        raise HTTPException(
            status_code=400,
            detail="Google Authenticator is already enabled. Disable it first before re-enrolling.",
        )
    secret = generate_totp_secret()
    user.totp_pending_secret_enc = encrypt_secret(secret, _storage_root)
    account_label = user.email or user.username
    otpauth_uri = build_otpauth_uri(secret, account_label, TOTP_ISSUER)
    qr_data_url = make_totp_qr_data_url(otpauth_uri)
    write_audit_log(db, user, "2FA setup started", "Generated Google Authenticator enrollment secret", _client_ip(request))
    db.commit()
    return {
        "secret": secret,
        "otpauth_uri": otpauth_uri,
        "qr_data_url": qr_data_url,
        "issuer": TOTP_ISSUER,
        "account": account_label,
    }


@router.post("/api/auth/2fa/enable")
def enable_2fa(
    request: Request,
    payload: dict[str, Any] = Body(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is already enabled")
    current_password = str(payload.get("current_password") or "")
    code = str(payload.get("code") or "").strip()
    if not verify_password(current_password, user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect")

    pending_secret = decrypt_secret(user.totp_pending_secret_enc or "", _storage_root)
    if not pending_secret:
        raise HTTPException(status_code=400, detail="No pending 2FA setup found. Generate a QR code first.")

    ok, matched_step = verify_totp_code(pending_secret, code, last_step=0, window=1)
    if not ok:
        raise HTTPException(status_code=400, detail="Invalid 6-digit code. Check the time on your phone and try again.")

    plaintext_codes, hashed_codes = generate_backup_codes(8)
    import json

    user.totp_secret_enc = user.totp_pending_secret_enc
    user.totp_pending_secret_enc = ""
    user.totp_enabled = True
    user.totp_enrolled_at = utcnow()
    user.last_totp_step = matched_step
    user.backup_codes_hash_json = json.dumps(hashed_codes)
    write_audit_log(db, user, "2FA enabled", "Google Authenticator TOTP enabled", _client_ip(request))
    db.commit()
    return {
        "enabled": True,
        "backup_codes": plaintext_codes,
        "user": user_dict(user),
    }


@router.post("/api/auth/2fa/disable")
def disable_2fa(
    request: Request,
    payload: dict[str, Any] = Body(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is not currently enabled")
    current_password = str(payload.get("current_password") or "")
    code = str(payload.get("code") or "").strip()
    if not verify_password(current_password, user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect")

    secret = decrypt_secret(user.totp_secret_enc or "", _storage_root)
    ok, _ = verify_totp_code(secret, code, last_step=user.last_totp_step or 0, window=1) if secret else (False, 0)
    if not ok:
        backup_ok, _ = verify_and_consume_backup_code(code, user.backup_codes_hash_json or "[]")
        if not backup_ok:
            raise HTTPException(status_code=400, detail="Enter a valid 6-digit authenticator code or recovery code")

    user.totp_secret_enc = ""
    user.totp_pending_secret_enc = ""
    user.totp_enabled = False
    user.totp_enrolled_at = None
    user.last_totp_step = 0
    user.backup_codes_hash_json = "[]"
    write_audit_log(db, user, "2FA disabled", "Google Authenticator TOTP disabled by user", _client_ip(request))
    db.commit()
    return {"enabled": False, "user": user_dict(user)}


@router.post("/api/auth/2fa/backup-codes")
def regenerate_backup_codes(
    request: Request,
    payload: dict[str, Any] = Body(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not user.totp_enabled:
        raise HTTPException(status_code=400, detail="Enable 2FA first before generating recovery codes")
    current_password = str(payload.get("current_password") or "")
    code = str(payload.get("code") or "").strip()
    if not verify_password(current_password, user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    secret = decrypt_secret(user.totp_secret_enc or "", _storage_root)
    ok, matched_step = verify_totp_code(secret, code, last_step=user.last_totp_step or 0, window=1)
    if not ok:
        raise HTTPException(status_code=400, detail="Enter the current 6-digit code from Google Authenticator")

    import json

    plaintext_codes, hashed_codes = generate_backup_codes(8)
    user.last_totp_step = matched_step
    user.backup_codes_hash_json = json.dumps(hashed_codes)
    write_audit_log(db, user, "2FA backup codes regenerated", "Previous recovery codes invalidated", _client_ip(request))
    db.commit()
    return {"backup_codes": plaintext_codes, "user": user_dict(user)}


# --- User & Audit Log Management ---

@router.get("/api/users")
def list_users(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    rows = db.query(User).order_by(User.id.asc()).all()
    is_manager = has_permission(user.role, "users:manage")
    return {"items": [user_dict(u, include_security=is_manager or u.id == user.id) for u in rows]}


@router.post("/api/users", status_code=201)
def create_user(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("users:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    username = str(payload.get("username") or "").strip().lower()
    role = str(payload.get("role") or "employee").strip().lower()
    designation = str(payload.get("designation") or "").strip()
    email = str(payload.get("email") or "").strip()
    password = str(payload.get("password") or "")
    must_change = bool(payload.get("must_change_password", True))

    if not name:
        raise HTTPException(status_code=422, detail="Full name is required")
    if not USERNAME_RE.match(username):
        raise HTTPException(
            status_code=422,
            detail="Username must be 2-48 chars using lowercase letters, numbers, dots, underscores, or hyphens.",
        )
    if role not in VALID_ROLES:
        raise HTTPException(status_code=422, detail="Role must be owner, admin, or employee")
    pw_err = validate_password_strength(password)
    if pw_err:
        raise HTTPException(status_code=422, detail=pw_err)
    if db.query(User.id).filter(User.username == username).first():
        raise HTTPException(status_code=409, detail="Username is already taken")

    initials = "".join(w[0] for w in name.split() if w)[:2].upper() or username[:2].upper()
    tint = {"owner": "owner", "admin": "blue", "employee": "sage"}.get(role, "sage")
    new_user = User(
        uid=f"u-{uuid.uuid4().hex[:10]}",
        username=username,
        name=name,
        email=email,
        initials=initials,
        designation=designation,
        tint=tint,
        role=role,
        password_hash=hash_password(password),
        must_change_password=must_change,
        active=True,
    )
    db.add(new_user)
    write_audit_log(db, actor, "User created", f"{new_user.name} (@{new_user.username}, {new_user.role})", _client_ip(request))
    db.commit()
    db.refresh(new_user)
    return {"user": user_dict(new_user)}


@router.patch("/api/users/{uid}")
def update_user(
    uid: str,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("users:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    target = db.query(User).filter(User.uid == uid).one_or_none()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")

    invalidate_sessions = False
    changes: list[str] = []

    if "name" in payload and payload["name"] is not None:
        clean_name = str(payload["name"]).strip()
        if not clean_name:
            raise HTTPException(status_code=422, detail="Name cannot be empty")
        target.name = clean_name
        target.initials = "".join(w[0] for w in clean_name.split() if w)[:2].upper() or target.initials
        changes.append("name")

    if "designation" in payload and payload["designation"] is not None:
        target.designation = str(payload["designation"]).strip()
        changes.append("designation")

    if "email" in payload and payload["email"] is not None:
        target.email = str(payload["email"]).strip()

    if "role" in payload and payload["role"] is not None:
        new_role = str(payload["role"]).strip().lower()
        if new_role not in VALID_ROLES:
            raise HTTPException(status_code=422, detail="Invalid role")
        if target.uid == actor.uid and new_role != "owner":
            raise HTTPException(status_code=400, detail="You cannot demote your own owner account")
        if target.role == "owner" and new_role != "owner":
            other_owners = db.query(User.id).filter(User.role == "owner", User.active.is_(True), User.id != target.id).count()
            if other_owners == 0:
                raise HTTPException(status_code=400, detail="At least one active owner account must remain")
        if new_role != target.role:
            target.role = new_role
            invalidate_sessions = True
            changes.append(f"role={new_role}")

    if "active" in payload and payload["active"] is not None:
        new_active = bool(payload["active"])
        if target.uid == actor.uid and not new_active:
            raise HTTPException(status_code=400, detail="You cannot deactivate your own signed-in account")
        if target.role == "owner" and not new_active:
            other_owners = db.query(User.id).filter(User.role == "owner", User.active.is_(True), User.id != target.id).count()
            if other_owners == 0:
                raise HTTPException(status_code=400, detail="At least one active owner account must remain")
        if new_active != target.active:
            target.active = new_active
            if not new_active:
                invalidate_sessions = True
            changes.append("activated" if new_active else "deactivated")

    if payload.get("unlock"):
        target.failed_login_attempts = 0
        target.locked_until = None
        changes.append("unlocked")

    if payload.get("reset_2fa"):
        target.totp_secret_enc = ""
        target.totp_pending_secret_enc = ""
        target.totp_enabled = False
        target.totp_enrolled_at = None
        target.last_totp_step = 0
        target.backup_codes_hash_json = "[]"
        invalidate_sessions = True
        changes.append("2fa-reset")

    new_password = str(payload.get("new_password") or "")
    if new_password:
        pw_err = validate_password_strength(new_password)
        if pw_err:
            raise HTTPException(status_code=422, detail=pw_err)
        target.password_hash = hash_password(new_password)
        target.must_change_password = bool(payload.get("must_change_password", True))
        target.failed_login_attempts = 0
        target.locked_until = None
        invalidate_sessions = True
        changes.append("password-reset")

    if invalidate_sessions:
        target.token_version = int(target.token_version or 1) + 1
        db.query(UserSession).filter(UserSession.user_id == target.id, UserSession.revoked.is_(False)).update(
            {"revoked": True}, synchronize_session=False
        )

    write_audit_log(
        db,
        actor,
        "User updated",
        f"{target.name} (@{target.username}): {', '.join(changes) or 'no changes'}",
        _client_ip(request),
    )
    db.commit()
    db.refresh(target)
    return {"user": user_dict(target)}


@router.get("/api/audit-logs")
def list_audit_logs(
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    _actor: User = Depends(require_perm("users:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(AuditLog)
    total = query.count()
    rows = query.order_by(AuditLog.id.desc()).offset(offset).limit(limit).all()
    return {
        "total": total,
        "items": [
            {
                "id": r.id,
                "user_uid": r.user_uid,
                "username": r.username,
                "user_name": r.user_name,
                "role": r.role,
                "action": r.action,
                "detail": r.detail,
                "ip_address": r.ip_address,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ],
    }
