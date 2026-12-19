"""API routes for Sample Dispatched Details, Order Tracing & Follow-ups, Pricing Management, and Model Costing Papers."""
from __future__ import annotations

import json
import mimetypes
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from .auth import get_current_user, require_perm, write_audit_log
from .db import (
    CostingPaper,
    CustomFieldConfig,
    Dispatch,
    Model,
    Order,
    OrderFollowUp,
    Photo,
    PricingRecord,
    SampleDispatch,
    User,
    get_db,
)
from .storage import storage_url

router = APIRouter(prefix="/api", tags=["final-modules"])

_STORAGE_ROOT_REF: Path | None = None

ORDER_STATUSES = [
    "Order Placed",
    "Order Confirmed",
    "In Production",
    "Production Pending",
    "Awaiting Material",
    "Sample Pending",
    "Sample Approved",
    "Ready for Dispatch",
    "Partially Dispatched",
    "Dispatched to Client",
    "Delivered",
    "Completed",
    "On Hold",
    "Cancelled",
]

PRICING_UNITS = [
    "Per Piece",
    "Per Metre",
    "Per Pair",
    "Per Set",
    "Per Kilogram",
    "Per Gram",
    "Per Roll",
    "Per Yard",
    "Per Dozen",
    "Custom Units",
]

ALLOWED_PAPER_EXTS = {".pdf", ".jpg", ".jpeg", ".png"}
ALLOWED_SAMPLE_IMG_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
MAX_PAPER_BYTES = 25 * 1024 * 1024


def configure_final_routes(storage_root: Path) -> None:
    global _STORAGE_ROOT_REF
    _STORAGE_ROOT_REF = storage_root
    (storage_root / "costing_papers").mkdir(parents=True, exist_ok=True)
    (storage_root / "samples").mkdir(parents=True, exist_ok=True)


def _storage_root() -> Path:
    root = _STORAGE_ROOT_REF or (Path(__file__).resolve().parents[1] / "storage").resolve()
    (root / "costing_papers").mkdir(parents=True, exist_ok=True)
    (root / "samples").mkdir(parents=True, exist_ok=True)
    return root


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _parse_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def _parse_json_dict(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _find_model(db: Session, model_no: str | None) -> Model | None:
    cleaned = (model_no or "").strip()
    if not cleaned:
        return None
    m = db.query(Model).filter(Model.model_no == cleaned).one_or_none()
    if m is None:
        m = db.query(Model).filter(func.lower(Model.model_no) == cleaned.lower()).first()
    return m


def _primary_photo_url(db: Session, model_id: int | None) -> str:
    if not model_id:
        return ""
    ph = (
        db.query(Photo)
        .filter(Photo.model_id == model_id)
        .order_by(Photo.sort_order.asc(), Photo.id.asc())
        .first()
    )
    return storage_url(ph.thumb_path or ph.storage_path) if ph else ""


def _next_code(db: Session, col: Any, prefix: str, start: int = 1001) -> str:
    rows = db.query(col).all()
    max_num = start - 1
    for (code,) in rows:
        if code and str(code).startswith(prefix):
            tail = str(code)[len(prefix) :]
            if tail.isdigit():
                max_num = max(max_num, int(tail))
    return f"{prefix}{max_num + 1}"


def _sanitize_custom_columns(raw_cols: Any) -> list[dict[str, str]]:
    if not isinstance(raw_cols, list):
        return []
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for idx, c in enumerate(raw_cols):
        if not isinstance(c, dict):
            continue
        label = str(c.get("label") or "").strip()
        if not label:
            continue
        key = str(c.get("key") or "").strip() or re.sub(r"[^a-z0-9_]+", "_", label.lower()).strip("_") or f"col_{idx + 1}"
        if key in seen:
            suffix = 2
            while f"{key}_{suffix}" in seen:
                suffix += 1
            key = f"{key}_{suffix}"
        seen.add(key)
        ctype = str(c.get("type") or "text").strip().lower()
        out.append({"key": key, "label": label, "type": ctype if ctype in {"text", "number", "date"} else "text"})
    return out


def _get_custom_cols(db: Session, module_key: str) -> list[dict[str, str]]:
    cfg = db.query(CustomFieldConfig).filter(CustomFieldConfig.module_key == module_key).one_or_none()
    return _parse_json_list(cfg.columns_json) if cfg else []


# ---------------------------------------------------------------------------
# Custom Columns Config (Sample Dispatched Details & Pricing Management)
# ---------------------------------------------------------------------------


@router.get("/custom-fields/{module_key}")
def get_custom_fields(
    module_key: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if module_key not in {"sample_dispatches", "pricing_records"}:
        raise HTTPException(status_code=404, detail="Unknown custom field module")
    return {"module_key": module_key, "columns": _get_custom_cols(db, module_key)}


@router.put("/custom-fields/{module_key}")
def save_custom_fields(
    module_key: str,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if module_key not in {"sample_dispatches", "pricing_records"}:
        raise HTTPException(status_code=404, detail="Unknown custom field module")
    needed = "samples:write" if module_key == "sample_dispatches" else "pricing:write"
    from .security import has_permission

    if not has_permission(actor.role, needed):
        raise HTTPException(status_code=403, detail="Not permitted to edit columns for this section")
    cols = _sanitize_custom_columns(payload.get("columns"))
    cfg = db.query(CustomFieldConfig).filter(CustomFieldConfig.module_key == module_key).one_or_none()
    if cfg is None:
        cfg = CustomFieldConfig(module_key=module_key, columns_json=json.dumps(cols, ensure_ascii=False))
        db.add(cfg)
    else:
        cfg.columns_json = json.dumps(cols, ensure_ascii=False)
        cfg.updated_at = _utcnow()
    db.commit()
    return {"module_key": module_key, "columns": cols}


# ---------------------------------------------------------------------------
# 1. Sample Dispatched Details
# ---------------------------------------------------------------------------


def _sample_dict(row: SampleDispatch, db: Session | None = None) -> dict[str, Any]:
    img = row.model_image_url or ""
    if not img and row.model_id and db is not None:
        img = _primary_photo_url(db, row.model_id)
    sent_url = row.sent_sample_image_url or ""
    if not sent_url and row.sent_sample_image_path:
        sent_url = f"/api/sample-dispatches/file/{Path(row.sent_sample_image_path).name}"
    return {
        "id": row.id,
        "sample_code": row.sample_code,
        "model_id": row.model_id,
        "model_no": row.model_no or "",
        "model_image_url": img,
        "factory_name": row.factory_name or "",
        "sample_sent_by": row.sample_sent_by or "",
        "sample_sending_date": row.sample_sending_date or "",
        "sent_sample_image_url": sent_url,
        "sample_returning_date": row.sample_returning_date or "",
        "receiving_factory_name": row.receiving_factory_name or "",
        "sample_received_by": row.sample_received_by or "",
        "remark_1": row.remark_1 or "",
        "remark_2": row.remark_2 or "",
        "extra_cols": _parse_json_dict(row.extra_cols_json),
        "history": _parse_json_list(row.history_json),
        "version": int(row.version or 1),
        "created_by_name": row.created_by_name or "",
        "updated_by_name": row.updated_by_name or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@router.get("/sample-dispatches/file/{filename}")
def serve_sample_image(filename: str, _user: User = Depends(get_current_user)) -> FileResponse:
    root = (_storage_root() / "samples").resolve()
    target = (root / Path(filename).name).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise HTTPException(status_code=404, detail="Sample image not found")
    return FileResponse(target, headers={"Cache-Control": "private, max-age=3600"})


async def _save_sample_upload(upload: UploadFile) -> tuple[str, str]:
    orig = upload.filename or "sample.jpg"
    ext = Path(orig).suffix.lower()
    if ext not in ALLOWED_SAMPLE_IMG_EXTS:
        raise HTTPException(status_code=400, detail="Unsupported sample image format (use JPG, PNG, or WEBP)")
    data = await upload.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty sample image")
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Sample image exceeds 15 MB")
    fname = f"smp-{uuid.uuid4().hex}{ext}"
    dest = (_storage_root() / "samples" / fname).resolve()
    dest.write_bytes(data)
    return fname, f"/api/sample-dispatches/file/{fname}"


@router.get("/sample-dispatches")
def list_sample_dispatches(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    factory_name: str | None = Query(None),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(SampleDispatch)
    if model_no:
        query = query.filter(func.lower(SampleDispatch.model_no) == model_no.strip().lower())
    if factory_name:
        pat_f = f"%{factory_name.strip()}%"
        query = query.filter(
            or_(SampleDispatch.factory_name.ilike(pat_f), SampleDispatch.receiving_factory_name.ilike(pat_f))
        )
    if from_date:
        query = query.filter(SampleDispatch.sample_sending_date >= from_date.strip())
    if to_date:
        query = query.filter(SampleDispatch.sample_sending_date <= to_date.strip())
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                SampleDispatch.sample_code.ilike(pat),
                SampleDispatch.model_no.ilike(pat),
                SampleDispatch.factory_name.ilike(pat),
                SampleDispatch.receiving_factory_name.ilike(pat),
                SampleDispatch.sample_sent_by.ilike(pat),
                SampleDispatch.sample_received_by.ilike(pat),
                SampleDispatch.remark_1.ilike(pat),
                SampleDispatch.remark_2.ilike(pat),
                SampleDispatch.extra_cols_json.ilike(pat),
            )
        )
    total = query.count()
    rows = query.order_by(SampleDispatch.id.desc()).offset(offset).limit(limit).all()
    return {
        "items": [_sample_dict(r, db) for r in rows],
        "total": total,
        "custom_columns": _get_custom_cols(db, "sample_dispatches"),
    }


@router.post("/sample-dispatches", status_code=201)
def create_sample_dispatch(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("samples:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    mno = str(payload.get("model_no") or "").strip()
    model = _find_model(db, mno) if mno else None
    canonical = model.model_no if model else mno
    img_url = str(payload.get("model_image_url") or "").strip()
    if not img_url and model is not None:
        img_url = _primary_photo_url(db, model.id)
    now_iso = _utcnow().isoformat()
    row = SampleDispatch(
        sample_code=_next_code(db, SampleDispatch.sample_code, "SMP-", 1001),
        model_id=model.id if model else None,
        model_no=canonical,
        model_image_url=img_url,
        factory_name=str(payload.get("factory_name") or "").strip(),
        sample_sent_by=str(payload.get("sample_sent_by") or actor.name or "").strip(),
        sample_sending_date=str(payload.get("sample_sending_date") or "").strip(),
        sent_sample_image_url=str(payload.get("sent_sample_image_url") or "").strip(),
        sample_returning_date=str(payload.get("sample_returning_date") or "").strip(),
        receiving_factory_name=str(payload.get("receiving_factory_name") or "").strip(),
        sample_received_by=str(payload.get("sample_received_by") or "").strip(),
        remark_1=str(payload.get("remark_1") or "").strip(),
        remark_2=str(payload.get("remark_2") or "").strip(),
        extra_cols_json=json.dumps(payload.get("extra_cols") if isinstance(payload.get("extra_cols"), dict) else {}, ensure_ascii=False),
        history_json=json.dumps(
            [{"event": "Created", "at": now_iso, "byName": actor.name, "summary": f"Sent by {payload.get('sample_sent_by') or actor.name} to {payload.get('factory_name') or '—'}"}],
            ensure_ascii=False,
        ),
        version=1,
        created_by_uid=actor.uid,
        created_by_name=actor.name,
        updated_by_name=actor.name,
    )
    db.add(row)
    write_audit_log(db, actor, "Sample dispatch created", f"{row.sample_code} · {canonical or '—'} · {row.factory_name}", request.client.host if request.client else "")
    db.commit()
    db.refresh(row)
    return {"sample": _sample_dict(row, db)}


@router.patch("/sample-dispatches/{sample_id}")
def update_sample_dispatch(
    sample_id: int,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("samples:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(SampleDispatch).filter(SampleDispatch.id == sample_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Sample dispatch record not found")
    changes: list[str] = []
    if "model_no" in payload:
        mno = str(payload.get("model_no") or "").strip()
        model = _find_model(db, mno) if mno else None
        new_mno = model.model_no if model else mno
        if new_mno != row.model_no:
            changes.append(f"model: {row.model_no or '—'} → {new_mno or '—'}")
        row.model_id = model.id if model else None
        row.model_no = new_mno
        if model is not None and not payload.get("model_image_url"):
            row.model_image_url = _primary_photo_url(db, model.id)
    for f in (
        "model_image_url",
        "factory_name",
        "sample_sent_by",
        "sample_sending_date",
        "sample_returning_date",
        "receiving_factory_name",
        "sample_received_by",
        "remark_1",
        "remark_2",
    ):
        if f in payload and payload[f] is not None:
            new_v = str(payload[f]).strip()
            old_v = getattr(row, f) or ""
            if new_v != old_v:
                changes.append(f"{f}: {old_v or '—'} → {new_v or '—'}")
            setattr(row, f, new_v)
    if "extra_cols" in payload and isinstance(payload["extra_cols"], dict):
        cur = _parse_json_dict(row.extra_cols_json)
        cur.update({str(k): "" if v is None else v for k, v in payload["extra_cols"].items()})
        row.extra_cols_json = json.dumps(cur, ensure_ascii=False)
    if changes:
        hist = _parse_json_list(row.history_json)
        hist.append({"event": "Updated", "at": _utcnow().isoformat(), "byName": actor.name, "summary": "; ".join(changes[:6])})
        row.history_json = json.dumps(hist, ensure_ascii=False)
    row.version = int(row.version or 1) + 1
    row.updated_by_name = actor.name
    row.updated_at = _utcnow()
    write_audit_log(db, actor, "Sample dispatch updated", f"{row.sample_code} · {row.model_no or '—'}", request.client.host if request.client else "")
    db.commit()
    db.refresh(row)
    return {"sample": _sample_dict(row, db)}


@router.post("/sample-dispatches/{sample_id}/image")
async def upload_sample_image(
    sample_id: int,
    file: UploadFile = File(...),
    actor: User = Depends(require_perm("samples:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(SampleDispatch).filter(SampleDispatch.id == sample_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Sample dispatch record not found")
    fname, url = await _save_sample_upload(file)
    row.sent_sample_image_path = fname
    row.sent_sample_image_url = url
    hist = _parse_json_list(row.history_json)
    hist.append({"event": "Sample photo uploaded", "at": _utcnow().isoformat(), "byName": actor.name, "summary": file.filename or fname})
    row.history_json = json.dumps(hist, ensure_ascii=False)
    row.updated_by_name = actor.name
    row.updated_at = _utcnow()
    db.commit()
    db.refresh(row)
    return {"sample": _sample_dict(row, db)}


@router.delete("/sample-dispatches/{sample_id}")
def delete_sample_dispatch(
    sample_id: int,
    request: Request,
    actor: User = Depends(require_perm("samples:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(SampleDispatch).filter(SampleDispatch.id == sample_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Sample dispatch record not found")
    code = row.sample_code
    if row.sent_sample_image_path:
        target = (_storage_root() / "samples" / Path(row.sent_sample_image_path).name).resolve()
        if target.is_file():
            try:
                target.unlink()
            except OSError:
                pass
    db.delete(row)
    write_audit_log(db, actor, "Sample dispatch deleted", code, request.client.host if request.client else "")
    db.commit()
    return {"deleted": sample_id}


# ---------------------------------------------------------------------------
# 2. Order Tracing & Multiple Follow-Ups
# ---------------------------------------------------------------------------


def _follow_up_dict(fu: OrderFollowUp) -> dict[str, Any]:
    return {
        "id": fu.id,
        "order_id": fu.order_id,
        "order_code": fu.order_code or "",
        "model_no": fu.model_no or "",
        "follow_up_date": fu.follow_up_date or "",
        "employee_name": fu.employee_name or "",
        "contact": fu.contact or "",
        "details": fu.details or "",
        "current_progress": fu.current_progress or "",
        "pending_work": fu.pending_work or "",
        "next_follow_up_date": fu.next_follow_up_date or "",
        "remarks": fu.remarks or "",
        "created_by_name": fu.created_by_name or "",
        "created_at": fu.created_at.isoformat() if fu.created_at else None,
        "updated_at": fu.updated_at.isoformat() if fu.updated_at else None,
    }


def _resolve_order(db: Session, ref: str) -> Order:
    order = db.query(Order).filter(
        or_(Order.order_code == ref, Order.id == (int(ref) if str(ref).isdigit() else -1))
    ).first()
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found")
    return order


@router.get("/order-statuses")
def get_order_statuses(_user: User = Depends(get_current_user)) -> dict[str, Any]:
    return {"statuses": ORDER_STATUSES}


@router.get("/order-tracing")
def list_order_tracing(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    order_code: str | None = Query(None),
    factory_name: str | None = Query(None),
    customer: str | None = Query(None),
    employee: str | None = Query(None),
    status: str | None = Query(None),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(Order)
    if model_no:
        query = query.filter(Order.model_no.ilike(f"%{model_no.strip()}%"))
    if order_code:
        query = query.filter(Order.order_code.ilike(f"%{order_code.strip()}%"))
    if factory_name:
        query = query.filter(Order.factory_name.ilike(f"%{factory_name.strip()}%"))
    if customer:
        query = query.filter(Order.customer.ilike(f"%{customer.strip()}%"))
    if employee:
        pat_e = f"%{employee.strip()}%"
        query = query.filter(or_(Order.assigned_employee.ilike(pat_e), Order.order_placed_by.ilike(pat_e)))
    if status and status != "All":
        query = query.filter(Order.status == status.strip())
    if from_date:
        query = query.filter(Order.order_date >= from_date.strip())
    if to_date:
        query = query.filter(Order.order_date <= to_date.strip())
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                Order.order_code.ilike(pat),
                Order.model_no.ilike(pat),
                Order.item.ilike(pat),
                Order.customer.ilike(pat),
                Order.factory_name.ilike(pat),
                Order.assigned_employee.ilike(pat),
                Order.order_placed_by.ilike(pat),
                Order.notes.ilike(pat),
                Order.status.ilike(pat),
            )
        )
    orders = query.order_by(Order.id.desc()).all()
    order_ids = [o.id for o in orders]
    fu_rows = (
        db.query(OrderFollowUp)
        .filter(OrderFollowUp.order_id.in_(order_ids))
        .order_by(OrderFollowUp.follow_up_date.desc(), OrderFollowUp.id.desc())
        .all()
        if order_ids
        else []
    )
    fu_by_order: dict[int, list[dict[str, Any]]] = {}
    for fu in fu_rows:
        fu_by_order.setdefault(fu.order_id, []).append(_follow_up_dict(fu))

    disp_sums: dict[int, float] = {}
    if order_ids:
        for oid, tot in (
            db.query(Dispatch.order_id, func.coalesce(func.sum(Dispatch.qty), 0.0))
            .filter(Dispatch.order_id.in_(order_ids))
            .group_by(Dispatch.order_id)
            .all()
        ):
            disp_sums[oid] = float(tot or 0.0)

    items = []
    for o in orders:
        f_list = fu_by_order.get(o.id, [])
        done = disp_sums.get(o.id, 0.0)
        qty = float(o.required_qty or 0.0)
        rate = float(getattr(o, "order_rate", 0.0) or 0.0)
        total_val = float(getattr(o, "total_value", 0.0) or 0.0) or round(qty * rate, 2)
        items.append(
            {
                "id": o.id,
                "order_code": o.order_code,
                "model_id": o.model_id,
                "model_no": o.model_no or "",
                "model_image_url": _primary_photo_url(db, o.model_id),
                "item": o.item or "",
                "customer": o.customer or "",
                "location": o.location or "",
                "factory_name": getattr(o, "factory_name", "") or "",
                "required_qty": qty,
                "unit": getattr(o, "unit", "pcs") or "pcs",
                "order_rate": rate,
                "total_value": total_val,
                "order_date": o.order_date or "",
                "dispatch_date": o.dispatch_date or "",
                "expected_completion_date": getattr(o, "expected_completion_date", "") or "",
                "delivery_date": o.delivery_date or "",
                "order_placed_by": getattr(o, "order_placed_by", "") or o.created_by_name or "",
                "assigned_employee": getattr(o, "assigned_employee", "") or "",
                "status": getattr(o, "status", "Order Placed") or "Order Placed",
                "notes": o.notes or "",
                "dispatched_qty": done,
                "remaining_qty": max(0.0, round(qty - done, 4)),
                "follow_up_count": len(f_list),
                "latest_follow_up": f_list[0] if f_list else None,
                "follow_ups": f_list,
                "version": int(getattr(o, "version", 1) or 1),
                "created_at": o.created_at.isoformat() if o.created_at else None,
                "updated_at": o.updated_at.isoformat() if o.updated_at else None,
            }
        )
    return {"items": items, "total": len(items), "statuses": ORDER_STATUSES}


@router.get("/orders/{order_ref}/follow-ups")
def list_order_follow_ups(
    order_ref: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    order = _resolve_order(db, order_ref)
    rows = (
        db.query(OrderFollowUp)
        .filter(OrderFollowUp.order_id == order.id)
        .order_by(OrderFollowUp.follow_up_date.desc(), OrderFollowUp.id.desc())
        .all()
    )
    return {"order_code": order.order_code, "items": [_follow_up_dict(r) for r in rows]}


@router.post("/orders/{order_ref}/follow-ups", status_code=201)
def create_order_follow_up(
    order_ref: str,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:followup")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    order = _resolve_order(db, order_ref)
    fu = OrderFollowUp(
        order_id=order.id,
        order_code=order.order_code,
        model_no=order.model_no or "",
        follow_up_date=str(payload.get("follow_up_date") or _utcnow().date().isoformat()).strip(),
        employee_name=str(payload.get("employee_name") or actor.name or "").strip(),
        contact=str(payload.get("contact") or "").strip(),
        details=str(payload.get("details") or "").strip(),
        current_progress=str(payload.get("current_progress") or "").strip(),
        pending_work=str(payload.get("pending_work") or "").strip(),
        next_follow_up_date=str(payload.get("next_follow_up_date") or "").strip(),
        remarks=str(payload.get("remarks") or "").strip(),
        created_by_uid=actor.uid,
        created_by_name=actor.name,
    )
    db.add(fu)
    new_status = str(payload.get("status") or "").strip()
    if new_status and new_status in ORDER_STATUSES:
        order.status = new_status
        order.updated_at = _utcnow()
    write_audit_log(
        db,
        actor,
        "Order follow-up added",
        f"{order.order_code} · {order.model_no} · {fu.current_progress or fu.details[:40]}",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(fu)
    return {"follow_up": _follow_up_dict(fu), "order_status": order.status}


@router.patch("/follow-ups/{follow_up_id}")
def update_order_follow_up(
    follow_up_id: int,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:followup")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    fu = db.query(OrderFollowUp).filter(OrderFollowUp.id == follow_up_id).one_or_none()
    if fu is None:
        raise HTTPException(status_code=404, detail="Follow-up entry not found")
    for f in (
        "follow_up_date",
        "employee_name",
        "contact",
        "details",
        "current_progress",
        "pending_work",
        "next_follow_up_date",
        "remarks",
    ):
        if f in payload and payload[f] is not None:
            setattr(fu, f, str(payload[f]).strip())
    fu.updated_at = _utcnow()
    write_audit_log(db, actor, "Order follow-up updated", f"{fu.order_code} · #{fu.id}", request.client.host if request.client else "")
    db.commit()
    db.refresh(fu)
    return {"follow_up": _follow_up_dict(fu)}


@router.delete("/follow-ups/{follow_up_id}")
def delete_order_follow_up(
    follow_up_id: int,
    request: Request,
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    fu = db.query(OrderFollowUp).filter(OrderFollowUp.id == follow_up_id).one_or_none()
    if fu is None:
        raise HTTPException(status_code=404, detail="Follow-up entry not found")
    code = fu.order_code
    db.delete(fu)
    write_audit_log(db, actor, "Order follow-up deleted", f"{code} · #{follow_up_id}", request.client.host if request.client else "")
    db.commit()
    return {"deleted": follow_up_id}


# ---------------------------------------------------------------------------
# 3. Pricing Management
# ---------------------------------------------------------------------------


def _pricing_dict(row: PricingRecord, db: Session | None = None) -> dict[str, Any]:
    img = row.product_image_url or ""
    if not img and row.model_id and db is not None:
        img = _primary_photo_url(db, row.model_id)
    return {
        "id": row.id,
        "pricing_code": row.pricing_code,
        "model_id": row.model_id,
        "model_no": row.model_no or "",
        "product_image_url": img,
        "rate": float(row.rate or 0.0),
        "quantity": float(row.quantity or 1.0),
        "total_amount": float(row.total_amount or 0.0),
        "factory_name": row.factory_name or "",
        "work_type": row.work_type or "",
        "price_date": row.price_date or "",
        "unit": row.unit or "Per Piece",
        "custom_unit": row.custom_unit or "",
        "effective_unit": (row.custom_unit or row.unit) if row.unit == "Custom Units" else row.unit,
        "remarks": row.remarks or "",
        "extra_cols": _parse_json_dict(row.extra_cols_json),
        "history": _parse_json_list(row.history_json),
        "version": int(row.version or 1),
        "created_by_name": row.created_by_name or "",
        "updated_by_name": row.updated_by_name or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@router.get("/pricing")
def list_pricing(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    factory_name: str | None = Query(None),
    work_type: str | None = Query(None),
    unit: str | None = Query(None),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    _user: User = Depends(require_perm("pricing:read")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(PricingRecord)
    if model_no:
        query = query.filter(func.lower(PricingRecord.model_no) == model_no.strip().lower())
    if factory_name:
        query = query.filter(PricingRecord.factory_name.ilike(f"%{factory_name.strip()}%"))
    if work_type:
        query = query.filter(PricingRecord.work_type.ilike(f"%{work_type.strip()}%"))
    if unit and unit != "All":
        query = query.filter(PricingRecord.unit == unit.strip())
    if from_date:
        query = query.filter(PricingRecord.price_date >= from_date.strip())
    if to_date:
        query = query.filter(PricingRecord.price_date <= to_date.strip())
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                PricingRecord.pricing_code.ilike(pat),
                PricingRecord.model_no.ilike(pat),
                PricingRecord.factory_name.ilike(pat),
                PricingRecord.work_type.ilike(pat),
                PricingRecord.unit.ilike(pat),
                PricingRecord.custom_unit.ilike(pat),
                PricingRecord.remarks.ilike(pat),
                PricingRecord.extra_cols_json.ilike(pat),
            )
        )
    rows = query.order_by(PricingRecord.price_date.desc(), PricingRecord.id.desc()).all()
    items = [_pricing_dict(r, db) for r in rows]
    return {
        "items": items,
        "total": len(items),
        "units": PRICING_UNITS,
        "custom_columns": _get_custom_cols(db, "pricing_records"),
    }


@router.post("/pricing", status_code=201)
def create_pricing(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("pricing:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    mno = str(payload.get("model_no") or "").strip()
    model = _find_model(db, mno) if mno else None
    canonical = model.model_no if model else mno
    img_url = str(payload.get("product_image_url") or "").strip()
    if not img_url and model is not None:
        img_url = _primary_photo_url(db, model.id)

    rate = max(0.0, _safe_float(payload.get("rate"), 0.0))
    qty = max(0.0, _safe_float(payload.get("quantity"), 1.0))
    total = round(rate * qty, 2)
    unit = str(payload.get("unit") or "Per Piece").strip()
    if unit not in PRICING_UNITS:
        unit = "Custom Units"
    custom_unit = str(payload.get("custom_unit") or "").strip()

    row = PricingRecord(
        pricing_code=_next_code(db, PricingRecord.pricing_code, "PRC-", 1001),
        model_id=model.id if model else None,
        model_no=canonical,
        product_image_url=img_url,
        rate=rate,
        quantity=qty,
        total_amount=total,
        factory_name=str(payload.get("factory_name") or "").strip(),
        work_type=str(payload.get("work_type") or "").strip(),
        price_date=str(payload.get("price_date") or _utcnow().date().isoformat()).strip(),
        unit=unit,
        custom_unit=custom_unit,
        remarks=str(payload.get("remarks") or "").strip(),
        extra_cols_json=json.dumps(payload.get("extra_cols") if isinstance(payload.get("extra_cols"), dict) else {}, ensure_ascii=False),
        history_json=json.dumps(
            [
                {
                    "event": "Created",
                    "at": _utcnow().isoformat(),
                    "byName": actor.name,
                    "rate": rate,
                    "quantity": qty,
                    "total": total,
                    "unit": custom_unit if unit == "Custom Units" and custom_unit else unit,
                    "factory_name": str(payload.get("factory_name") or "").strip(),
                }
            ],
            ensure_ascii=False,
        ),
        version=1,
        created_by_uid=actor.uid,
        created_by_name=actor.name,
        updated_by_name=actor.name,
    )
    db.add(row)
    write_audit_log(db, actor, "Pricing added", f"{row.pricing_code} · {canonical or '—'} · ₹{rate} ({row.factory_name})", request.client.host if request.client else "")
    db.commit()
    db.refresh(row)
    return {"pricing": _pricing_dict(row, db)}


@router.patch("/pricing/{pricing_id}")
def update_pricing(
    pricing_id: int,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("pricing:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(PricingRecord).filter(PricingRecord.id == pricing_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Pricing record not found")

    if "model_no" in payload:
        mno = str(payload.get("model_no") or "").strip()
        model = _find_model(db, mno) if mno else None
        row.model_id = model.id if model else None
        row.model_no = model.model_no if model else mno
        if model is not None and not payload.get("product_image_url"):
            row.product_image_url = _primary_photo_url(db, model.id)
    if "product_image_url" in payload and payload["product_image_url"] is not None:
        row.product_image_url = str(payload["product_image_url"]).strip()
    for f in ("factory_name", "work_type", "price_date", "custom_unit", "remarks"):
        if f in payload and payload[f] is not None:
            setattr(row, f, str(payload[f]).strip())
    if "unit" in payload and payload["unit"]:
        u = str(payload["unit"]).strip()
        row.unit = u if u in PRICING_UNITS else "Custom Units"

    old_rate = float(row.rate or 0.0)
    old_qty = float(row.quantity or 1.0)
    if "rate" in payload:
        row.rate = max(0.0, _safe_float(payload["rate"], old_rate))
    if "quantity" in payload:
        row.quantity = max(0.0, _safe_float(payload["quantity"], old_qty))
    row.total_amount = round(float(row.rate) * float(row.quantity), 2)

    if "extra_cols" in payload and isinstance(payload["extra_cols"], dict):
        cur = _parse_json_dict(row.extra_cols_json)
        cur.update({str(k): "" if v is None else v for k, v in payload["extra_cols"].items()})
        row.extra_cols_json = json.dumps(cur, ensure_ascii=False)

    hist = _parse_json_list(row.history_json)
    hist.append(
        {
            "event": "Updated",
            "at": _utcnow().isoformat(),
            "byName": actor.name,
            "prev_rate": old_rate,
            "rate": float(row.rate),
            "quantity": float(row.quantity),
            "total": float(row.total_amount),
            "unit": row.custom_unit if row.unit == "Custom Units" and row.custom_unit else row.unit,
            "factory_name": row.factory_name or "",
        }
    )
    row.history_json = json.dumps(hist, ensure_ascii=False)
    row.version = int(row.version or 1) + 1
    row.updated_by_name = actor.name
    row.updated_at = _utcnow()
    write_audit_log(db, actor, "Pricing updated", f"{row.pricing_code} · {row.model_no} · ₹{old_rate} → ₹{row.rate}", request.client.host if request.client else "")
    db.commit()
    db.refresh(row)
    return {"pricing": _pricing_dict(row, db)}


@router.delete("/pricing/{pricing_id}")
def delete_pricing(
    pricing_id: int,
    request: Request,
    actor: User = Depends(require_perm("pricing:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(PricingRecord).filter(PricingRecord.id == pricing_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Pricing record not found")
    code = row.pricing_code
    db.delete(row)
    write_audit_log(db, actor, "Pricing deleted", code, request.client.host if request.client else "")
    db.commit()
    return {"deleted": pricing_id}


# ---------------------------------------------------------------------------
# 4. Costing Papers (embedded in Add Model & Edit Model — NO sidebar route)
# ---------------------------------------------------------------------------


def _paper_dict(row: CostingPaper) -> dict[str, Any]:
    pages = _parse_json_list(row.pages_json)
    formatted_pages = [
        {
            **p,
            "index": idx,
            "url": f"/api/costing-papers/{row.id}/file/{idx}",
        }
        for idx, p in enumerate(pages)
    ]
    vhist = _parse_json_list(row.version_history_json)
    formatted_hist = []
    for v in vhist:
        v_num = v.get("version")
        v_pages = [
            {**vp, "index": pidx, "url": f"/api/costing-papers/{row.id}/file/{pidx}?version={v_num}"}
            for pidx, vp in enumerate(v.get("pages") or [])
        ]
        formatted_hist.append({**v, "pages": v_pages})
    return {
        "id": row.id,
        "paper_code": row.paper_code,
        "model_id": row.model_id,
        "model_no": row.model_no or "",
        "title": row.title,
        "notes": row.notes or "",
        "page_count": len(formatted_pages),
        "pages": formatted_pages,
        "version": int(row.version or 1),
        "version_history": formatted_hist,
        "uploaded_by_name": row.uploaded_by_name or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


async def _save_paper_files(files: list[UploadFile], actor_name: str) -> list[dict[str, Any]]:
    saved: list[dict[str, Any]] = []
    root = _storage_root() / "costing_papers"
    for upload in files:
        orig = upload.filename or "costing-paper"
        ext = Path(orig).suffix.lower()
        if ext not in ALLOWED_PAPER_EXTS:
            raise HTTPException(status_code=400, detail=f"Unsupported format '{ext or orig}'. Use PDF, JPG, JPEG, or PNG.")
        data = await upload.read()
        if not data:
            raise HTTPException(status_code=400, detail=f"Empty file: {orig}")
        if len(data) > MAX_PAPER_BYTES:
            raise HTTPException(status_code=413, detail=f"{orig} exceeds 25 MB limit")
        fname = f"cp-{uuid.uuid4().hex}{ext}"
        dest = (root / fname).resolve()
        dest.write_bytes(data)
        ctype = upload.content_type or mimetypes.guess_type(orig)[0] or ("application/pdf" if ext == ".pdf" else "image/jpeg")
        saved.append(
            {
                "storage_path": fname,
                "filename": orig,
                "content_type": ctype,
                "size_bytes": len(data),
                "uploaded_at": _utcnow().isoformat(),
                "uploaded_by": actor_name,
            }
        )
    return saved


@router.get("/models/{model_no}/costing-papers")
def list_model_costing_papers(
    model_no: str,
    _user: User = Depends(require_perm("costing_papers:read")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = _find_model(db, model_no)
    if model is None:
        raise HTTPException(status_code=404, detail="Model not found")
    rows = (
        db.query(CostingPaper)
        .filter(CostingPaper.model_id == model.id)
        .order_by(CostingPaper.id.desc())
        .all()
    )
    return {"model_no": model.model_no, "items": [_paper_dict(r) for r in rows]}


@router.post("/models/{model_no}/costing-papers", status_code=201)
async def upload_model_costing_paper(
    model_no: str,
    request: Request,
    title: str = Form(""),
    notes: str = Form(""),
    files: list[UploadFile] = File(...),
    actor: User = Depends(require_perm("costing_papers:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = _find_model(db, model_no)
    if model is None:
        raise HTTPException(status_code=404, detail="Model not found")
    if not files:
        raise HTTPException(status_code=422, detail="Select at least one PDF, JPG, JPEG, or PNG file")
    pages = await _save_paper_files(files, actor.name)
    paper = CostingPaper(
        paper_code=_next_code(db, CostingPaper.paper_code, "CP-", 1001),
        model_id=model.id,
        model_no=model.model_no,
        title=title.strip() or f"{model.model_no} Costing Paper",
        notes=notes.strip(),
        pages_json=json.dumps(pages, ensure_ascii=False),
        version=1,
        version_history_json="[]",
        uploaded_by_uid=actor.uid,
        uploaded_by_name=actor.name,
    )
    db.add(paper)
    write_audit_log(db, actor, "Costing paper uploaded", f"{paper.paper_code} · {model.model_no} · {len(pages)} page(s)", request.client.host if request.client else "")
    db.commit()
    db.refresh(paper)
    return {"paper": _paper_dict(paper)}


@router.post("/costing-papers/{paper_id}/pages")
async def add_costing_paper_pages(
    paper_id: int,
    request: Request,
    files: list[UploadFile] = File(...),
    actor: User = Depends(require_perm("costing_papers:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    paper = db.query(CostingPaper).filter(CostingPaper.id == paper_id).one_or_none()
    if paper is None:
        raise HTTPException(status_code=404, detail="Costing paper not found")
    old_pages = _parse_json_list(paper.pages_json)
    new_pages = await _save_paper_files(files, actor.name)
    vhist = _parse_json_list(paper.version_history_json)
    vhist.append(
        {
            "version": int(paper.version or 1),
            "title": paper.title,
            "notes": paper.notes,
            "saved_at": _utcnow().isoformat(),
            "saved_by": actor.name,
            "pages": old_pages,
        }
    )
    paper.pages_json = json.dumps([*old_pages, *new_pages], ensure_ascii=False)
    paper.version_history_json = json.dumps(vhist, ensure_ascii=False)
    paper.version = int(paper.version or 1) + 1
    paper.updated_at = _utcnow()
    write_audit_log(db, actor, "Costing paper pages added", f"{paper.paper_code} · +{len(new_pages)} page(s)", request.client.host if request.client else "")
    db.commit()
    db.refresh(paper)
    return {"paper": _paper_dict(paper)}


@router.put("/costing-papers/{paper_id}")
async def replace_costing_paper(
    paper_id: int,
    request: Request,
    title: str = Form(""),
    notes: str = Form(""),
    files: list[UploadFile] = File(...),
    actor: User = Depends(require_perm("costing_papers:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    paper = db.query(CostingPaper).filter(CostingPaper.id == paper_id).one_or_none()
    if paper is None:
        raise HTTPException(status_code=404, detail="Costing paper not found")
    old_pages = _parse_json_list(paper.pages_json)
    new_pages = await _save_paper_files(files, actor.name)
    vhist = _parse_json_list(paper.version_history_json)
    vhist.append(
        {
            "version": int(paper.version or 1),
            "title": paper.title,
            "notes": paper.notes,
            "saved_at": _utcnow().isoformat(),
            "saved_by": actor.name,
            "pages": old_pages,
        }
    )
    if title.strip():
        paper.title = title.strip()
    if notes:
        paper.notes = notes.strip()
    paper.pages_json = json.dumps(new_pages, ensure_ascii=False)
    paper.version_history_json = json.dumps(vhist, ensure_ascii=False)
    paper.version = int(paper.version or 1) + 1
    paper.updated_at = _utcnow()
    write_audit_log(db, actor, "Costing paper replaced", f"{paper.paper_code} · v{paper.version}", request.client.host if request.client else "")
    db.commit()
    db.refresh(paper)
    return {"paper": _paper_dict(paper)}


@router.patch("/costing-papers/{paper_id}")
def update_costing_paper_meta(
    paper_id: int,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("costing_papers:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    paper = db.query(CostingPaper).filter(CostingPaper.id == paper_id).one_or_none()
    if paper is None:
        raise HTTPException(status_code=404, detail="Costing paper not found")
    if "title" in payload and payload["title"] is not None:
        paper.title = str(payload["title"]).strip() or paper.title
    if "notes" in payload and payload["notes"] is not None:
        paper.notes = str(payload["notes"]).strip()
    paper.updated_at = _utcnow()
    db.commit()
    db.refresh(paper)
    return {"paper": _paper_dict(paper)}


@router.delete("/costing-papers/{paper_id}")
def delete_costing_paper(
    paper_id: int,
    request: Request,
    actor: User = Depends(require_perm("costing_papers:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    paper = db.query(CostingPaper).filter(CostingPaper.id == paper_id).one_or_none()
    if paper is None:
        raise HTTPException(status_code=404, detail="Costing paper not found")
    code = paper.paper_code
    root = _storage_root() / "costing_papers"
    all_pages = [*_parse_json_list(paper.pages_json)]
    for v in _parse_json_list(paper.version_history_json):
        all_pages.extend(v.get("pages") or [])
    for p in all_pages:
        fname = p.get("storage_path")
        if fname:
            target = (root / Path(fname).name).resolve()
            if target.is_relative_to(root) and target.is_file():
                try:
                    target.unlink()
                except OSError:
                    pass
    db.delete(paper)
    write_audit_log(db, actor, "Costing paper deleted", code, request.client.host if request.client else "")
    db.commit()
    return {"deleted": paper_id}


@router.get("/costing-papers/{paper_id}/file/{page_index}")
def serve_costing_paper_file(
    paper_id: int,
    page_index: int,
    version: int | None = Query(None),
    download: bool = Query(False),
    _user: User = Depends(require_perm("costing_papers:read")),
    db: Session = Depends(get_db),
) -> FileResponse:
    paper = db.query(CostingPaper).filter(CostingPaper.id == paper_id).one_or_none()
    if paper is None:
        raise HTTPException(status_code=404, detail="Costing paper not found")
    pages = _parse_json_list(paper.pages_json)
    if version is not None and version != int(paper.version or 1):
        match = next((v for v in _parse_json_list(paper.version_history_json) if int(v.get("version") or 0) == version), None)
        if match is None:
            raise HTTPException(status_code=404, detail="Version not found")
        pages = match.get("pages") or []
    if page_index < 0 or page_index >= len(pages):
        raise HTTPException(status_code=404, detail="Page not found")
    meta = pages[page_index]
    root = (_storage_root() / "costing_papers").resolve()
    target = (root / Path(str(meta.get("storage_path") or "")).name).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise HTTPException(status_code=404, detail="Document file missing on disk")
    headers = {"Cache-Control": "private, max-age=3600"}
    filename = str(meta.get("filename") or target.name)
    return FileResponse(
        target,
        media_type=str(meta.get("content_type") or "application/octet-stream"),
        filename=filename if download else None,
        headers=headers,
    )
