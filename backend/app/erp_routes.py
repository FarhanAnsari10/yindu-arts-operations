"""Database-backed ERP API routes for Costings, Material Inventory & Approvals, Orders/Dispatches, Model Context, and Monthly Order Status Excel Manager."""
from __future__ import annotations

import csv
import io
import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from PIL import Image
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from .auth import get_current_user, require_perm, write_audit_log
from .db import (
    CostingRecord,
    Dispatch,
    MaterialAllocation,
    MaterialItem,
    MaterialMovement,
    Model,
    ModelMaterialRequirement,
    MonthlyOrderRow,
    MonthlyOrderSheet,
    Order,
    Photo,
    User,
    get_db,
)
from .security import has_permission, sanitize_excel_cell
from .storage import open_stored_image, storage_url

router = APIRouter(prefix="/api", tags=["erp"])

MONTH_NAMES = [
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]

STANDARD_MONTHLY_COLUMNS = [
    {"key": "model_no", "label": "Model Number", "type": "text"},
    {"key": "image_url", "label": "Model Image", "type": "image"},
    {"key": "quantity", "label": "Quantity / Requirement", "type": "text"},
    {"key": "order_date", "label": "Order Date", "type": "date"},
    {"key": "material_dispatch_date", "label": "Material Dispatch Date", "type": "date"},
    {"key": "received_designs", "label": "Received Designs", "type": "text"},
    {"key": "sent_pieces", "label": "Sent Pieces / Quantity and Date", "type": "text"},
    {"key": "delivery_date", "label": "Estimated / Confirmed Delivery Date", "type": "date"},
    {"key": "delivery_status", "label": "Delivery Type", "type": "text"},
    {"key": "factory_pax", "label": "Factory / Name / Pax", "type": "text"},
    {"key": "costing_by", "label": "Costing By", "type": "text"},
    {"key": "remarks", "label": "Remarks", "type": "text"},
]

MONTHLY_IMPORT_ALIASES: dict[str, set[str]] = {
    "model_no": {"model number", "model no", "model", "design no", "design number", "item no", "sku", "code"},
    "quantity": {"quantity requirement", "quantity", "requirement", "qty", "req qty", "required qty", "pcs", "pieces"},
    "order_date": {"order date", "order dt", "date of order", "booking date", "ordered date"},
    "material_dispatch_date": {"material dispatch date", "dispatch date", "mat dispatch date", "material dispatch", "dispatch dt"},
    "received_designs": {"received designs", "received design", "designs received", "rec designs", "received"},
    "sent_pieces": {"sent pieces quantity and date", "sent pieces", "sent pcs", "sent qty date", "sent quantity", "pieces sent", "sent"},
    "delivery_date": {"estimated confirmed delivery date", "delivery date", "est delivery date", "confirmed delivery date", "est conf delivery date", "due date"},
    "delivery_status": {"delivery type", "delivery status", "est conf", "estimated confirmed"},
    "factory_pax": {"factory name pax", "factory", "factory name", "pax", "artisan", "karigar", "maker", "worker"},
    "costing_by": {"costing by", "costing", "costed by", "costing person"},
    "remarks": {"remarks", "remark", "notes", "note", "comments", "comment"},
}

DATE_PATTERNS = (
    "%Y-%m-%d",
    "%Y/%m/%d",
    "%d/%m/%Y",
    "%d-%m-%Y",
    "%d/%m/%y",
    "%d-%m-%y",
    "%m/%d/%Y",
    "%d %b %Y",
    "%d %B %Y",
    "%d-%b-%Y",
    "%d-%B-%Y",
)

_STORAGE_ROOT_REF: Path | None = None


def configure_erp_routes(storage_root: Path) -> None:
    global _STORAGE_ROOT_REF
    _STORAGE_ROOT_REF = storage_root


def _get_storage_root() -> Path:
    if _STORAGE_ROOT_REF is not None:
        return _STORAGE_ROOT_REF
    return (Path(__file__).resolve().parents[1] / "storage").resolve()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _norm_header(val: Any) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", str(val or "").lower())).strip()


def _norm_date(value: Any) -> str:
    if value is None or value == "":
        return ""
    if hasattr(value, "date"):
        try:
            return value.date().isoformat()
        except Exception:
            pass
    if hasattr(value, "isoformat"):
        try:
            return str(value.isoformat())[:10]
        except Exception:
            pass
    if isinstance(value, (int, float)) and 20000 < value < 80000:
        from openpyxl.utils.datetime import from_excel

        try:
            dt = from_excel(value)
            if hasattr(dt, "date"):
                return dt.date().isoformat()
            return str(dt)[:10]
        except Exception:
            pass
    text = str(value).strip()
    if not text:
        return ""
    m_iso = re.search(r"(\d{4}-\d{2}-\d{2})", text)
    if m_iso:
        return m_iso.group(1)
    for pat in DATE_PATTERNS:
        try:
            return datetime.strptime(text, pat).date().isoformat()
        except ValueError:
            continue
    m_dmy = re.search(r"(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})", text)
    if m_dmy:
        seg = m_dmy.group(1)
        for pat in ("%d/%m/%Y", "%d-%m-%Y", "%d/%m/%y", "%d-%m-%y"):
            try:
                return datetime.strptime(seg, pat).date().isoformat()
            except ValueError:
                continue
    return ""


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        m = re.search(r"-?\d+(?:\.\d+)?", str(val))
        if m:
            try:
                return float(m.group(0))
            except ValueError:
                return default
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


def _primary_photo_url_for_model(db: Session, model_id: int | None) -> str:
    if not model_id:
        return ""
    ph = (
        db.query(Photo)
        .filter(Photo.model_id == model_id)
        .order_by(Photo.sort_order.asc(), Photo.id.asc())
        .first()
    )
    if ph is None:
        return ""
    return storage_url(ph.thumb_path or ph.storage_path)


def _next_code(db: Session, model_cls: Any, col: Any, prefix: str, start: int) -> str:
    rows = db.query(col).all()
    max_num = start - 1
    for (code,) in rows:
        if code and str(code).startswith(prefix):
            tail = str(code)[len(prefix) :]
            if tail.isdigit():
                max_num = max(max_num, int(tail))
    return f"{prefix}{max_num + 1}"


# ---------------------------------------------------------------------------
# Costing Calculator & Historical Records
# ---------------------------------------------------------------------------


def _compute_costing_totals(data: dict[str, Any]) -> dict[str, Any]:
    method = str(data.get("method") or "per_piece").strip().lower()
    if method not in {"per_piece", "per_hour", "hourly_labour", "quantity_based", "hybrid"}:
        method = "per_piece"
    quantity = max(0.0, _safe_float(data.get("quantity"), 1.0))
    rate_per_piece = max(0.0, _safe_float(data.get("rate_per_piece"), 0.0))
    hours = max(0.0, _safe_float(data.get("hours"), 0.0))
    hourly_rate = max(0.0, _safe_float(data.get("hourly_rate"), 0.0))
    labour_hours = max(0.0, _safe_float(data.get("labour_hours"), 0.0))
    labour_hourly_rate = max(0.0, _safe_float(data.get("labour_hourly_rate"), 0.0))
    material_cost = max(0.0, _safe_float(data.get("material_cost"), 0.0))
    additional_labour_cost = max(0.0, _safe_float(data.get("additional_labour_cost"), 0.0))
    operational_cost = max(0.0, _safe_float(data.get("operational_cost"), 0.0))
    adjustment_amount = _safe_float(data.get("adjustment_amount"), 0.0)

    raw_custom = data.get("custom_charges")
    custom_charges: list[dict[str, Any]] = []
    if isinstance(raw_custom, list):
        for c in raw_custom:
            if not isinstance(c, dict):
                continue
            label = str(c.get("label") or "").strip()
            amount = _safe_float(c.get("amount"), 0.0)
            if label or amount != 0.0:
                custom_charges.append({"label": label or "Custom Charge", "amount": round(amount, 2)})

    piece_total = quantity * rate_per_piece
    hour_total = hours * hourly_rate
    labour_hour_total = labour_hours * labour_hourly_rate
    custom_total = sum(float(c["amount"]) for c in custom_charges)

    total_cost = round(
        piece_total
        + hour_total
        + labour_hour_total
        + material_cost
        + additional_labour_cost
        + operational_cost
        + custom_total
        + adjustment_amount,
        2,
    )
    denom = quantity if quantity > 0 else 1.0
    cost_per_piece = round(total_cost / denom, 2)
    return {
        "method": method,
        "quantity": round(quantity, 4),
        "rate_per_piece": round(rate_per_piece, 2),
        "hours": round(hours, 2),
        "hourly_rate": round(hourly_rate, 2),
        "labour_hours": round(labour_hours, 2),
        "labour_hourly_rate": round(labour_hourly_rate, 2),
        "material_cost": round(material_cost, 2),
        "additional_labour_cost": round(additional_labour_cost, 2),
        "operational_cost": round(operational_cost, 2),
        "custom_charges": custom_charges,
        "adjustment_amount": round(adjustment_amount, 2),
        "total_cost": total_cost,
        "cost_per_piece": cost_per_piece,
    }


def _costing_dict(row: CostingRecord) -> dict[str, Any]:
    return {
        "id": row.id,
        "costing_code": row.costing_code,
        "model_id": row.model_id,
        "model_no": row.model_no or "",
        "order_id": row.order_id,
        "order_code": row.order_code or "",
        "title": row.title or "",
        "status": row.status or "Estimated",
        "method": row.method or "per_piece",
        "quantity": row.quantity,
        "rate_per_piece": row.rate_per_piece,
        "hours": row.hours,
        "hourly_rate": row.hourly_rate,
        "labour_hours": row.labour_hours,
        "labour_hourly_rate": row.labour_hourly_rate,
        "material_cost": row.material_cost,
        "additional_labour_cost": row.additional_labour_cost,
        "operational_cost": row.operational_cost,
        "custom_charges": _parse_json_list(row.custom_charges_json),
        "adjustment_amount": row.adjustment_amount,
        "total_cost": row.total_cost,
        "cost_per_piece": row.cost_per_piece,
        "notes": row.notes or "",
        "costing_by": row.costing_by or "",
        "created_by_uid": row.created_by_uid or "",
        "created_by_name": row.created_by_name or "",
        "updated_by_name": row.updated_by_name or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@router.get("/costings")
def list_costings(
    model_no: str | None = Query(None),
    order_code: str | None = Query(None),
    status: str | None = Query(None),
    method: str | None = Query(None),
    q: str | None = Query(None),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(CostingRecord)
    if model_no:
        query = query.filter(func.lower(CostingRecord.model_no) == model_no.strip().lower())
    if order_code:
        query = query.filter(func.lower(CostingRecord.order_code) == order_code.strip().lower())
    if status:
        query = query.filter(CostingRecord.status == status.strip())
    if method:
        query = query.filter(CostingRecord.method == method.strip())
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                CostingRecord.costing_code.ilike(pat),
                CostingRecord.model_no.ilike(pat),
                CostingRecord.order_code.ilike(pat),
                CostingRecord.title.ilike(pat),
                CostingRecord.costing_by.ilike(pat),
                CostingRecord.notes.ilike(pat),
            )
        )
    if from_date:
        try:
            dt_from = datetime.fromisoformat(from_date.strip())
            query = query.filter(CostingRecord.created_at >= dt_from)
        except ValueError:
            pass
    if to_date:
        try:
            dt_to = datetime.fromisoformat(to_date.strip() + "T23:59:59")
            query = query.filter(CostingRecord.created_at <= dt_to)
        except ValueError:
            pass
    total = query.count()
    rows = query.order_by(CostingRecord.updated_at.desc(), CostingRecord.id.desc()).offset(offset).limit(limit).all()
    return {"items": [_costing_dict(r) for r in rows], "total": total, "limit": limit, "offset": offset}


@router.post("/costings", status_code=201)
def create_costing(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("catalogue:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    calc = _compute_costing_totals(payload)
    model_no = str(payload.get("model_no") or "").strip()
    model = _find_model(db, model_no) if model_no else None
    canonical_model_no = model.model_no if model else model_no

    order_code = str(payload.get("order_code") or "").strip()
    order_id = payload.get("order_id")
    order_obj = None
    if order_id:
        order_obj = db.query(Order).filter(Order.id == int(order_id)).one_or_none()
    elif order_code:
        order_obj = db.query(Order).filter(Order.order_code == order_code).one_or_none()
    if order_obj is not None:
        order_code = order_obj.order_code
        if not canonical_model_no and order_obj.model_no:
            canonical_model_no = order_obj.model_no
            model = _find_model(db, canonical_model_no)

    status = str(payload.get("status") or "Estimated").strip()
    if status not in {"Estimated", "Confirmed"}:
        status = "Estimated"

    row = CostingRecord(
        costing_code=_next_code(db, CostingRecord, CostingRecord.costing_code, "CST-", 1001),
        model_id=model.id if model else None,
        model_no=canonical_model_no,
        order_id=order_obj.id if order_obj else None,
        order_code=order_code,
        title=str(payload.get("title") or "").strip() or f"{canonical_model_no or 'Custom'} Costing",
        status=status,
        method=calc["method"],
        quantity=calc["quantity"],
        rate_per_piece=calc["rate_per_piece"],
        hours=calc["hours"],
        hourly_rate=calc["hourly_rate"],
        labour_hours=calc["labour_hours"],
        labour_hourly_rate=calc["labour_hourly_rate"],
        material_cost=calc["material_cost"],
        additional_labour_cost=calc["additional_labour_cost"],
        operational_cost=calc["operational_cost"],
        custom_charges_json=json.dumps(calc["custom_charges"], ensure_ascii=False),
        adjustment_amount=calc["adjustment_amount"],
        total_cost=calc["total_cost"],
        cost_per_piece=calc["cost_per_piece"],
        notes=str(payload.get("notes") or "").strip(),
        costing_by=str(payload.get("costing_by") or actor.name or "").strip(),
        created_by_uid=actor.uid,
        created_by_name=actor.name,
        updated_by_name=actor.name,
    )
    db.add(row)
    if bool(payload.get("sync_to_model")) and model is not None:
        model.cost = calc["cost_per_piece"]
        model.updated_at = _utcnow()
    write_audit_log(
        db,
        actor,
        "Costing saved",
        f"{row.costing_code} · {canonical_model_no or 'No model'} · Total ₹{calc['total_cost']} ({status})",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(row)
    return {"costing": _costing_dict(row)}


@router.patch("/costings/{costing_id}")
def update_costing(
    costing_id: int,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("catalogue:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(CostingRecord).filter(CostingRecord.id == costing_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Costing record not found")

    merged = {**_costing_dict(row), **payload}
    calc = _compute_costing_totals(merged)

    if "model_no" in payload:
        mno = str(payload.get("model_no") or "").strip()
        m = _find_model(db, mno) if mno else None
        row.model_id = m.id if m else None
        row.model_no = m.model_no if m else mno
    if "order_code" in payload or "order_id" in payload:
        oc = str(payload.get("order_code") or "").strip()
        oid = payload.get("order_id")
        ord_obj = db.query(Order).filter(Order.id == int(oid)).one_or_none() if oid else (db.query(Order).filter(Order.order_code == oc).one_or_none() if oc else None)
        row.order_id = ord_obj.id if ord_obj else None
        row.order_code = ord_obj.order_code if ord_obj else oc
    if "title" in payload and payload["title"] is not None:
        row.title = str(payload["title"]).strip()
    if "status" in payload and payload["status"] in {"Estimated", "Confirmed"}:
        row.status = str(payload["status"])
    if "notes" in payload and payload["notes"] is not None:
        row.notes = str(payload["notes"]).strip()
    if "costing_by" in payload and payload["costing_by"] is not None:
        row.costing_by = str(payload["costing_by"]).strip()

    row.method = calc["method"]
    row.quantity = calc["quantity"]
    row.rate_per_piece = calc["rate_per_piece"]
    row.hours = calc["hours"]
    row.hourly_rate = calc["hourly_rate"]
    row.labour_hours = calc["labour_hours"]
    row.labour_hourly_rate = calc["labour_hourly_rate"]
    row.material_cost = calc["material_cost"]
    row.additional_labour_cost = calc["additional_labour_cost"]
    row.operational_cost = calc["operational_cost"]
    row.custom_charges_json = json.dumps(calc["custom_charges"], ensure_ascii=False)
    row.adjustment_amount = calc["adjustment_amount"]
    row.total_cost = calc["total_cost"]
    row.cost_per_piece = calc["cost_per_piece"]
    row.updated_by_name = actor.name
    row.updated_at = _utcnow()

    if bool(payload.get("sync_to_model")) and row.model_id:
        model = db.query(Model).filter(Model.id == row.model_id).one_or_none()
        if model is not None:
            model.cost = calc["cost_per_piece"]
            model.updated_at = _utcnow()

    write_audit_log(
        db,
        actor,
        "Costing updated",
        f"{row.costing_code} · {row.model_no or 'No model'} · Total ₹{calc['total_cost']}",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(row)
    return {"costing": _costing_dict(row)}


@router.delete("/costings/{costing_id}")
def delete_costing(
    costing_id: int,
    request: Request,
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(CostingRecord).filter(CostingRecord.id == costing_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Costing record not found")
    code = row.costing_code
    db.delete(row)
    write_audit_log(db, actor, "Costing deleted", code, request.client.host if request.client else "")
    db.commit()
    return {"deleted": costing_id}


# ---------------------------------------------------------------------------
# Material Inventory, Model Requirements & Approval Workflow
# ---------------------------------------------------------------------------


def _material_status(stock_qty: float, reorder_level: float, required_qty: float | None = None) -> str:
    if stock_qty <= 0:
        return "Unavailable"
    if required_qty is not None and stock_qty < required_qty:
        return "Insufficient"
    if stock_qty <= reorder_level:
        return "Low Stock"
    return "Available"


def _material_dict(item: MaterialItem, pending_qty: float = 0.0) -> dict[str, Any]:
    return {
        "id": item.id,
        "code": item.code,
        "name": item.name,
        "category": item.category or "",
        "unit": item.unit or "pcs",
        "stock_qty": round(float(item.stock_qty or 0.0), 3),
        "reorder_level": round(float(item.reorder_level or 0.0), 3),
        "unit_cost": round(float(item.unit_cost or 0.0), 2),
        "pending_requested_qty": round(pending_qty, 3),
        "status": _material_status(float(item.stock_qty or 0.0), float(item.reorder_level or 0.0)),
        "notes": item.notes or "",
        "created_at": item.created_at.isoformat() if item.created_at else None,
        "updated_at": item.updated_at.isoformat() if item.updated_at else None,
    }


def _match_material(db: Session, material_id: int | None, material_name: str) -> MaterialItem | None:
    if material_id:
        m = db.query(MaterialItem).filter(MaterialItem.id == int(material_id)).one_or_none()
        if m is not None:
            return m
    cleaned = (material_name or "").strip()
    if not cleaned:
        return None
    m = db.query(MaterialItem).filter(func.lower(MaterialItem.name) == cleaned.lower()).first()
    if m is None:
        m = db.query(MaterialItem).filter(func.lower(MaterialItem.code) == cleaned.lower()).first()
    return m


def _allocation_dict(row: MaterialAllocation, mat: MaterialItem | None = None) -> dict[str, Any]:
    avail = float(mat.stock_qty) if mat is not None else None
    req = float(row.required_qty or 0.0)
    shortage = round(max(0.0, req - avail), 3) if avail is not None else None
    if mat is None:
        avail_status = "Unregistered"
    elif avail <= 0:
        avail_status = "Unavailable"
    elif avail < req:
        avail_status = "Insufficient"
    else:
        avail_status = "Available"

    return {
        "id": row.id,
        "request_code": row.request_code,
        "model_id": row.model_id,
        "model_no": row.model_no or "",
        "material_id": row.material_id,
        "material_name": row.material_name,
        "required_qty": round(req, 3),
        "unit": row.unit or (mat.unit if mat else "pcs"),
        "qty_label": row.qty_label or f"{req:g} {row.unit or (mat.unit if mat else 'pcs')}".strip(),
        "available_qty": round(avail, 3) if avail is not None else None,
        "shortage_qty": shortage,
        "availability_status": avail_status,
        "note": row.note or "",
        "status": row.status,
        "requested_by_uid": row.requested_by_uid or "",
        "requested_by_name": row.requested_by_name or "",
        "decided_by_uid": row.decided_by_uid or "",
        "decided_by_name": row.decided_by_name or "",
        "decided_at": row.decided_at.isoformat() if row.decided_at else None,
        "history": _parse_json_list(row.history_json),
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _movement_dict(row: MaterialMovement) -> dict[str, Any]:
    return {
        "id": row.id,
        "material_id": row.material_id,
        "material_name": row.material_name,
        "allocation_id": row.allocation_id,
        "request_code": row.request_code or "",
        "model_no": row.model_no or "",
        "change_qty": round(float(row.change_qty or 0.0), 3),
        "balance_after": round(float(row.balance_after or 0.0), 3),
        "movement_type": row.movement_type,
        "actor_uid": row.actor_uid or "",
        "actor_name": row.actor_name or "",
        "note": row.note or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


@router.get("/materials")
def list_materials(
    q: str | None = Query(None),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(MaterialItem)
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                MaterialItem.name.ilike(pat),
                MaterialItem.code.ilike(pat),
                MaterialItem.category.ilike(pat),
            )
        )
    items = query.order_by(MaterialItem.name.asc()).all()
    pending_rows = (
        db.query(MaterialAllocation.material_id, func.sum(MaterialAllocation.required_qty))
        .filter(MaterialAllocation.status == "Pending", MaterialAllocation.material_id.isnot(None))
        .group_by(MaterialAllocation.material_id)
        .all()
    )
    pending_map = {int(mid): float(tot or 0.0) for mid, tot in pending_rows if mid is not None}
    return {"items": [_material_dict(it, pending_map.get(it.id, 0.0)) for it in items]}


@router.post("/materials", status_code=201)
def create_material(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=422, detail="Material name is required")
    dup = db.query(MaterialItem.id).filter(func.lower(MaterialItem.name) == name.lower()).first()
    if dup:
        raise HTTPException(status_code=409, detail=f"Material '{name}' already exists")

    stock_qty = max(0.0, _safe_float(payload.get("stock_qty"), 0.0))
    code = str(payload.get("code") or "").strip() or _next_code(db, MaterialItem, MaterialItem.code, "MAT-", 101)
    if db.query(MaterialItem.id).filter(MaterialItem.code == code).first():
        raise HTTPException(status_code=409, detail=f"Material code '{code}' already exists")

    item = MaterialItem(
        code=code,
        name=name,
        category=str(payload.get("category") or "").strip(),
        unit=str(payload.get("unit") or "pcs").strip() or "pcs",
        stock_qty=stock_qty,
        reorder_level=max(0.0, _safe_float(payload.get("reorder_level"), 0.0)),
        unit_cost=max(0.0, _safe_float(payload.get("unit_cost"), 0.0)),
        notes=str(payload.get("notes") or "").strip(),
    )
    db.add(item)
    db.flush()
    if stock_qty > 0:
        db.add(
            MaterialMovement(
                material_id=item.id,
                material_name=item.name,
                change_qty=stock_qty,
                balance_after=stock_qty,
                movement_type="stock_in",
                actor_uid=actor.uid,
                actor_name=actor.name,
                note="Initial stock",
            )
        )
    write_audit_log(db, actor, "Material added", f"{item.code} · {item.name} ({stock_qty} {item.unit})", request.client.host if request.client else "")
    db.commit()
    db.refresh(item)
    return {"material": _material_dict(item)}


@router.patch("/materials/{material_id}")
def update_material(
    material_id: int,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    item = db.query(MaterialItem).filter(MaterialItem.id == material_id).one_or_none()
    if item is None:
        raise HTTPException(status_code=404, detail="Material not found")
    old_qty = float(item.stock_qty or 0.0)
    if "name" in payload and payload["name"]:
        new_name = str(payload["name"]).strip()
        if new_name.lower() != item.name.lower():
            dup = db.query(MaterialItem.id).filter(func.lower(MaterialItem.name) == new_name.lower(), MaterialItem.id != item.id).first()
            if dup:
                raise HTTPException(status_code=409, detail=f"Material '{new_name}' already exists")
            item.name = new_name
    for f in ("category", "unit", "notes"):
        if f in payload and payload[f] is not None:
            setattr(item, f, str(payload[f]).strip())
    if "reorder_level" in payload:
        item.reorder_level = max(0.0, _safe_float(payload["reorder_level"], item.reorder_level))
    if "unit_cost" in payload:
        item.unit_cost = max(0.0, _safe_float(payload["unit_cost"], item.unit_cost))
    if "stock_qty" in payload or "delta_qty" in payload:
        if "delta_qty" in payload and payload["delta_qty"] is not None:
            new_qty = max(0.0, old_qty + _safe_float(payload["delta_qty"], 0.0))
        else:
            new_qty = max(0.0, _safe_float(payload.get("stock_qty"), old_qty))
        diff = round(new_qty - old_qty, 3)
        item.stock_qty = new_qty
        if diff != 0:
            db.add(
                MaterialMovement(
                    material_id=item.id,
                    material_name=item.name,
                    change_qty=diff,
                    balance_after=new_qty,
                    movement_type="stock_in" if diff > 0 else "stock_adjust",
                    actor_uid=actor.uid,
                    actor_name=actor.name,
                    note=str(payload.get("adjust_note") or "Manual stock update").strip(),
                )
            )
    item.updated_at = _utcnow()
    write_audit_log(db, actor, "Material updated", f"{item.code} · {item.name} · stock {item.stock_qty} {item.unit}", request.client.host if request.client else "")
    db.commit()
    db.refresh(item)
    return {"material": _material_dict(item)}


@router.get("/models/{model_no}/materials")
def get_model_materials(
    model_no: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = _find_model(db, model_no)
    if model is None:
        raise HTTPException(status_code=404, detail="Model not found")
    reqs = db.query(ModelMaterialRequirement).filter(ModelMaterialRequirement.model_id == model.id).all()
    mat_ids = [r.material_id for r in reqs if r.material_id]
    mats = {m.id: m for m in db.query(MaterialItem).filter(MaterialItem.id.in_(mat_ids)).all()} if mat_ids else {}
    out = []
    for r in reqs:
        mat = mats.get(r.material_id) if r.material_id else _match_material(db, None, r.material_name)
        avail = float(mat.stock_qty) if mat is not None else 0.0
        req_q = float(r.required_qty or 0.0)
        shortage = max(0.0, round(req_q - avail, 3))
        if mat is None or avail <= 0:
            st = "Unavailable"
        elif avail < req_q:
            st = "Insufficient"
        else:
            st = "Available"
        out.append(
            {
                "id": r.id,
                "model_no": model.model_no,
                "material_id": mat.id if mat else r.material_id,
                "material_name": mat.name if mat else r.material_name,
                "required_qty": round(req_q, 3),
                "unit": r.unit or (mat.unit if mat else "pcs"),
                "available_qty": round(avail, 3),
                "shortage_qty": shortage,
                "status": st,
                "notes": r.notes or "",
            }
        )
    return {"model_no": model.model_no, "items": out}


@router.put("/models/{model_no}/materials")
def save_model_materials(
    model_no: str,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("catalogue:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = _find_model(db, model_no)
    if model is None:
        raise HTTPException(status_code=404, detail="Model not found")
    rows = payload.get("items")
    if not isinstance(rows, list):
        raise HTTPException(status_code=422, detail="items must be a list")

    db.query(ModelMaterialRequirement).filter(ModelMaterialRequirement.model_id == model.id).delete(synchronize_session=False)
    for item in rows:
        if not isinstance(item, dict):
            continue
        m_name = str(item.get("material_name") or item.get("name") or "").strip()
        m_id = item.get("material_id")
        matched = _match_material(db, int(m_id) if m_id else None, m_name)
        if not m_name and matched is not None:
            m_name = matched.name
        if not m_name:
            continue
        req_qty = max(0.01, _safe_float(item.get("required_qty"), 1.0))
        unit = str(item.get("unit") or (matched.unit if matched else "pcs")).strip() or "pcs"
        db.add(
            ModelMaterialRequirement(
                model_id=model.id,
                model_no=model.model_no,
                material_id=matched.id if matched else None,
                material_name=matched.name if matched else m_name,
                required_qty=req_qty,
                unit=unit,
                notes=str(item.get("notes") or "").strip(),
            )
        )
    db.commit()
    return get_model_materials(model.model_no, actor, db)


@router.get("/allocations")
def list_allocations(
    status: str | None = Query(None),
    model_no: str | None = Query(None),
    mine: bool = Query(False),
    actor: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(MaterialAllocation)
    if status and status != "All":
        query = query.filter(MaterialAllocation.status == status.strip())
    if model_no:
        query = query.filter(func.lower(MaterialAllocation.model_no) == model_no.strip().lower())
    if mine:
        query = query.filter(MaterialAllocation.requested_by_uid == actor.uid)
    rows = query.order_by(MaterialAllocation.id.desc()).all()
    mat_ids = {r.material_id for r in rows if r.material_id}
    mats_by_id = {m.id: m for m in db.query(MaterialItem).filter(MaterialItem.id.in_(mat_ids)).all()} if mat_ids else {}
    all_mats_by_name = {m.name.lower(): m for m in db.query(MaterialItem).all()}
    items = []
    for r in rows:
        mat = mats_by_id.get(r.material_id) if r.material_id else all_mats_by_name.get((r.material_name or "").lower())
        items.append(_allocation_dict(r, mat))
    return {"items": items}


@router.post("/allocations", status_code=201)
def create_allocation(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    mat_id = payload.get("material_id")
    mat_name = str(payload.get("material_name") or payload.get("material") or "").strip()
    matched = _match_material(db, int(mat_id) if mat_id else None, mat_name)
    if matched is not None and not mat_name:
        mat_name = matched.name
    if not mat_name:
        raise HTTPException(status_code=422, detail="Material name is required")

    raw_qty = payload.get("required_qty") if "required_qty" in payload else payload.get("qty")
    req_qty = max(0.0, _safe_float(raw_qty, 0.0))
    qty_label = str(payload.get("qty_label") or payload.get("qty") or "").strip()
    if req_qty <= 0 and not qty_label:
        raise HTTPException(status_code=422, detail="Quantity must be greater than zero")

    unit = str(payload.get("unit") or (matched.unit if matched else "pcs")).strip() or "pcs"
    if not qty_label:
        qty_label = f"{req_qty:g} {unit}".strip()

    model_no = str(payload.get("model_no") or "").strip()
    model = _find_model(db, model_no) if model_no else None
    canonical_model_no = model.model_no if model else model_no

    now_iso = _utcnow().isoformat()
    note = str(payload.get("note") or "").strip()
    history = [{"event": "Submitted", "at": now_iso, "byName": actor.name, "note": note}]

    row = MaterialAllocation(
        request_code=_next_code(db, MaterialAllocation, MaterialAllocation.request_code, "AL-", 1041),
        model_id=model.id if model else None,
        model_no=canonical_model_no,
        material_id=matched.id if matched else None,
        material_name=matched.name if matched else mat_name,
        required_qty=req_qty,
        unit=unit,
        qty_label=qty_label,
        note=note,
        status="Pending",
        requested_by_uid=actor.uid,
        requested_by_name=actor.name,
        history_json=json.dumps(history, ensure_ascii=False),
    )
    db.add(row)
    write_audit_log(
        db,
        actor,
        "Material requested",
        f"{row.request_code} · {row.material_name} ({row.qty_label}) · model {row.model_no or '—'}",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(row)
    return {"allocation": _allocation_dict(row, matched)}


@router.post("/allocations/{allocation_id}/decide")
def decide_allocation(
    allocation_id: int,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("allocations:approve")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(MaterialAllocation).filter(MaterialAllocation.id == allocation_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Allocation request not found")
    if row.status != "Pending":
        raise HTTPException(status_code=409, detail=f"Allocation is already {row.status}")
    if row.requested_by_uid and row.requested_by_uid == actor.uid:
        raise HTTPException(status_code=403, detail="A requester cannot approve or reject their own request")

    decision = str(payload.get("decision") or "").strip().lower()
    if decision not in {"approve", "reject"}:
        raise HTTPException(status_code=422, detail="decision must be 'approve' or 'reject'")
    note = str(payload.get("note") or "").strip()
    force = bool(payload.get("force", False))

    mat = _match_material(db, row.material_id, row.material_name)
    now = _utcnow()
    history = _parse_json_list(row.history_json)

    if decision == "approve":
        if mat is not None and row.required_qty > 0:
            avail = float(mat.stock_qty or 0.0)
            if avail < row.required_qty and not force:
                shortage = round(row.required_qty - avail, 3)
                raise HTTPException(
                    status_code=409,
                    detail=f"Insufficient stock for {mat.name}: available {avail:g} {mat.unit}, required {row.required_qty:g} {mat.unit} (shortage {shortage:g}). Restock first or force approve.",
                )
            new_balance = round(max(0.0, avail - row.required_qty), 3)
            mat.stock_qty = new_balance
            mat.updated_at = now
            row.material_id = mat.id
            db.add(
                MaterialMovement(
                    material_id=mat.id,
                    material_name=mat.name,
                    allocation_id=row.id,
                    request_code=row.request_code,
                    model_no=row.model_no or "",
                    change_qty=-round(row.required_qty, 3),
                    balance_after=new_balance,
                    movement_type="allocation_approved",
                    actor_uid=actor.uid,
                    actor_name=actor.name,
                    note=note or f"Approved allocation {row.request_code}",
                )
            )
        row.status = "Approved"
        history.append({"event": "Approved", "at": now.isoformat(), "byName": actor.name, "note": note})
        audit_action = "Allocation approved"
    else:
        row.status = "Rejected"
        history.append({"event": "Rejected", "at": now.isoformat(), "byName": actor.name, "note": note})
        audit_action = "Allocation rejected"

    row.decided_by_uid = actor.uid
    row.decided_by_name = actor.name
    row.decided_at = now
    row.updated_at = now
    row.history_json = json.dumps(history, ensure_ascii=False)

    write_audit_log(
        db,
        actor,
        audit_action,
        f"{row.request_code} · {row.material_name} ({row.qty_label}){f' — {note}' if note else ''}",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(row)
    return {"allocation": _allocation_dict(row, mat), "material": _material_dict(mat) if mat else None}


@router.get("/material-movements")
def list_material_movements(
    material_id: int | None = Query(None),
    model_no: str | None = Query(None),
    limit: int = Query(100, ge=1, le=500),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(MaterialMovement)
    if material_id:
        query = query.filter(MaterialMovement.material_id == material_id)
    if model_no:
        query = query.filter(func.lower(MaterialMovement.model_no) == model_no.strip().lower())
    rows = query.order_by(MaterialMovement.id.desc()).limit(limit).all()
    return {"items": [_movement_dict(r) for r in rows]}


# ---------------------------------------------------------------------------
# Orders & Dispatches (Database-backed)
# ---------------------------------------------------------------------------


def _order_dict(row: Order) -> dict[str, Any]:
    return {
        "id": row.id,
        "order_code": row.order_code,
        "model_id": row.model_id,
        "model_no": row.model_no or "",
        "item": row.item or "",
        "customer": row.customer or "",
        "location": row.location or "",
        "required_qty": row.required_qty,
        "order_date": row.order_date or "",
        "dispatch_date": row.dispatch_date or "",
        "delivery_date": row.delivery_date or "",
        "notes": row.notes or "",
        "created_by_uid": row.created_by_uid or "",
        "created_by_name": row.created_by_name or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _dispatch_dict(row: Dispatch) -> dict[str, Any]:
    return {
        "id": row.id,
        "dispatch_code": row.dispatch_code,
        "order_id": row.order_id,
        "order_code": row.order_code or "",
        "qty": row.qty,
        "dispatch_date": row.dispatch_date or "",
        "by": row.by_name or "",
        "note": row.note or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


@router.get("/orders")
def list_orders(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    date_field: str = Query("order_date"),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(Order)
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                Order.order_code.ilike(pat),
                Order.model_no.ilike(pat),
                Order.item.ilike(pat),
                Order.customer.ilike(pat),
                Order.location.ilike(pat),
            )
        )
    if model_no:
        query = query.filter(func.lower(Order.model_no) == model_no.strip().lower())
    col = Order.order_date
    if date_field == "dispatch_date":
        col = Order.dispatch_date
    elif date_field == "delivery_date":
        col = Order.delivery_date
    if from_date:
        query = query.filter(col >= from_date.strip())
    if to_date:
        query = query.filter(col <= to_date.strip())

    orders = query.order_by(Order.id.desc()).all()
    dispatches = db.query(Dispatch).order_by(Dispatch.id.desc()).all()
    return {
        "orders": [_order_dict(o) for o in orders],
        "dispatches": [_dispatch_dict(d) for d in dispatches],
    }


@router.post("/orders", status_code=201)
def create_order(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model_no = str(payload.get("model_no") or "").strip()
    if not model_no:
        raise HTTPException(status_code=422, detail="model_no is required")
    model = _find_model(db, model_no)
    canonical_no = model.model_no if model else model_no
    req_qty = max(1.0, _safe_float(payload.get("required_qty"), 0.0))
    if req_qty <= 0:
        raise HTTPException(status_code=422, detail="required_qty must be positive")

    order = Order(
        order_code=_next_code(db, Order, Order.order_code, "OD-", 2092),
        model_id=model.id if model else None,
        model_no=canonical_no,
        item=str(payload.get("item") or (model.name if model else canonical_no)).strip(),
        customer=str(payload.get("customer") or "").strip(),
        location=str(payload.get("location") or "").strip(),
        required_qty=req_qty,
        order_date=_norm_date(payload.get("order_date")) or _utcnow().date().isoformat(),
        dispatch_date=_norm_date(payload.get("dispatch_date")),
        delivery_date=_norm_date(payload.get("delivery_date")),
        notes=str(payload.get("notes") or "").strip(),
        created_by_uid=actor.uid,
        created_by_name=actor.name,
    )
    db.add(order)
    write_audit_log(db, actor, "Order created", f"{order.order_code} · {order.model_no} · {order.required_qty:g} pcs", request.client.host if request.client else "")
    db.commit()
    db.refresh(order)
    return {"order": _order_dict(order)}


@router.patch("/orders/{order_ref}")
def update_order(
    order_ref: str,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    order = db.query(Order).filter(or_(Order.order_code == order_ref, Order.id == (int(order_ref) if order_ref.isdigit() else -1))).first()
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found")
    for field in ("item", "customer", "location", "notes"):
        if field in payload and payload[field] is not None:
            setattr(order, field, str(payload[field]).strip())
    if "model_no" in payload and payload["model_no"]:
        m = _find_model(db, str(payload["model_no"]))
        order.model_id = m.id if m else None
        order.model_no = m.model_no if m else str(payload["model_no"]).strip()
    if "required_qty" in payload:
        order.required_qty = max(1.0, _safe_float(payload["required_qty"], order.required_qty))
    for dfield in ("order_date", "dispatch_date", "delivery_date"):
        if dfield in payload:
            setattr(order, dfield, _norm_date(payload[dfield]))
    order.updated_at = _utcnow()
    db.commit()
    db.refresh(order)
    return {"order": _order_dict(order)}


@router.delete("/orders/{order_ref}")
def delete_order(
    order_ref: str,
    request: Request,
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    order = db.query(Order).filter(or_(Order.order_code == order_ref, Order.id == (int(order_ref) if order_ref.isdigit() else -1))).first()
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found")
    code = order.order_code
    db.query(Dispatch).filter(Dispatch.order_id == order.id).delete(synchronize_session=False)
    db.delete(order)
    write_audit_log(db, actor, "Order deleted", code, request.client.host if request.client else "")
    db.commit()
    return {"deleted": code}


@router.post("/dispatches", status_code=201)
def create_dispatch(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("dispatch:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    order_ref = str(payload.get("order_code") or payload.get("order_id") or "").strip()
    order = db.query(Order).filter(or_(Order.order_code == order_ref, Order.id == (int(order_ref) if order_ref.isdigit() else -1))).first()
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found")
    qty = _safe_float(payload.get("qty"), 0.0)
    if qty <= 0:
        raise HTTPException(status_code=422, detail="Enter a quantity greater than zero")
    already = float(db.query(func.coalesce(func.sum(Dispatch.qty), 0.0)).filter(Dispatch.order_id == order.id).scalar() or 0.0)
    remaining = float(order.required_qty or 0.0) - already
    if qty > remaining + 1e-6:
        raise HTTPException(status_code=400, detail=f"Only {remaining:g} pcs pending on {order.order_code} — dispatch cannot exceed required quantity.")

    ddate = _norm_date(payload.get("dispatch_date") or payload.get("date")) or _utcnow().date().isoformat()
    disp = Dispatch(
        dispatch_code=f"DSP-{uuid.uuid4().hex[:8].upper()}",
        order_id=order.id,
        order_code=order.order_code,
        qty=qty,
        dispatch_date=ddate,
        by_name=actor.name,
        note=str(payload.get("note") or "").strip(),
    )
    db.add(disp)
    if not order.dispatch_date:
        order.dispatch_date = ddate
    write_audit_log(db, actor, "Dispatch recorded", f"{order.order_code} · {order.model_no} · {qty:g} pcs", request.client.host if request.client else "")
    db.commit()
    db.refresh(disp)
    return {"dispatch": _dispatch_dict(disp)}


# ---------------------------------------------------------------------------
# Automatic Model Context / Auto-fill Endpoint
# ---------------------------------------------------------------------------


@router.get("/models/{model_no}/context")
def get_model_context(
    model_no: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = _find_model(db, model_no)
    if model is None:
        raise HTTPException(status_code=404, detail="Model not found")
    photos = (
        db.query(Photo)
        .filter(Photo.model_id == model.id)
        .order_by(Photo.sort_order.asc(), Photo.id.asc())
        .all()
    )
    costings = (
        db.query(CostingRecord)
        .filter(or_(CostingRecord.model_id == model.id, func.lower(CostingRecord.model_no) == model.model_no.lower()))
        .order_by(CostingRecord.updated_at.desc(), CostingRecord.id.desc())
        .limit(20)
        .all()
    )
    confirmed_costing = next((c for c in costings if c.status == "Confirmed"), None)
    latest_costing = confirmed_costing or (costings[0] if costings else None)

    mat_reqs = get_model_materials(model.model_no, _user, db).get("items", [])

    orders = (
        db.query(Order)
        .filter(or_(Order.model_id == model.id, func.lower(Order.model_no) == model.model_no.lower()))
        .order_by(Order.id.desc())
        .limit(20)
        .all()
    )
    order_ids = [o.id for o in orders]
    disp_sums = (
        dict(
            db.query(Dispatch.order_id, func.coalesce(func.sum(Dispatch.qty), 0.0))
            .filter(Dispatch.order_id.in_(order_ids))
            .group_by(Dispatch.order_id)
            .all()
        )
        if order_ids
        else {}
    )
    order_summaries = [
        {**_order_dict(o), "dispatched_qty": float(disp_sums.get(o.id, 0.0) or 0.0)}
        for o in orders
    ]

    monthly_rows = (
        db.query(MonthlyOrderRow, MonthlyOrderSheet)
        .join(MonthlyOrderSheet, MonthlyOrderSheet.id == MonthlyOrderRow.sheet_id)
        .filter(func.lower(MonthlyOrderRow.model_no) == model.model_no.lower())
        .order_by(MonthlyOrderSheet.year.desc(), MonthlyOrderSheet.month.desc(), MonthlyOrderRow.id.desc())
        .limit(20)
        .all()
    )

    from .main import model_dict  # safe circular import inside function

    return {
        "model": model_dict(model, photos),
        "latest_costing": _costing_dict(latest_costing) if latest_costing else None,
        "costings": [_costing_dict(c) for c in costings],
        "material_requirements": mat_reqs,
        "orders": order_summaries,
        "monthly_records": [
            {
                **_monthly_row_dict(r, db),
                "sheet_title": s.title,
                "year": s.year,
                "month": s.month,
            }
            for r, s in monthly_rows
        ],
    }


# ---------------------------------------------------------------------------
# Excel Manager – Monthly Order Status Management
# ---------------------------------------------------------------------------


def _sheet_dict(sheet: MonthlyOrderSheet, row_count: int = 0) -> dict[str, Any]:
    return {
        "id": sheet.id,
        "year": sheet.year,
        "month": sheet.month,
        "month_name": MONTH_NAMES[sheet.month] if 1 <= sheet.month <= 12 else str(sheet.month),
        "title": sheet.title,
        "custom_columns": _parse_json_list(sheet.custom_columns_json),
        "notes": sheet.notes or "",
        "row_count": row_count,
        "created_by_name": sheet.created_by_name or "",
        "created_at": sheet.created_at.isoformat() if sheet.created_at else None,
        "updated_at": sheet.updated_at.isoformat() if sheet.updated_at else None,
    }


def _monthly_row_dict(row: MonthlyOrderRow, db: Session | None = None, thumb_map: dict[int, str] | None = None) -> dict[str, Any]:
    img = row.image_url or ""
    if not img and row.model_id:
        if thumb_map is not None and row.model_id in thumb_map:
            img = thumb_map[row.model_id]
        elif db is not None:
            img = _primary_photo_url_for_model(db, row.model_id)
    return {
        "id": row.id,
        "sheet_id": row.sheet_id,
        "row_order": row.row_order,
        "model_id": row.model_id,
        "model_no": row.model_no or "",
        "image_url": img,
        "quantity": row.quantity or "",
        "order_date": row.order_date or "",
        "material_dispatch_date": row.material_dispatch_date or "",
        "received_designs": row.received_designs or "",
        "sent_pieces": row.sent_pieces or "",
        "sent_pieces_date": row.sent_pieces_date or "",
        "delivery_date": row.delivery_date or "",
        "delivery_status": row.delivery_status or "Estimated",
        "factory_pax": row.factory_pax or "",
        "costing_by": row.costing_by or "",
        "costing_id": row.costing_id,
        "remarks": row.remarks or "",
        "extra_cols": _parse_json_dict(row.extra_cols_json),
        "updated_by_name": row.updated_by_name or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def _thumb_map_for_rows(db: Session, rows: list[MonthlyOrderRow]) -> dict[int, str]:
    mids = list({r.model_id for r in rows if r.model_id and not r.image_url})
    if not mids:
        return {}
    photos = (
        db.query(Photo)
        .filter(Photo.model_id.in_(mids))
        .order_by(Photo.sort_order.asc(), Photo.id.asc())
        .all()
    )
    out: dict[int, str] = {}
    for p in photos:
        if p.model_id not in out:
            out[p.model_id] = storage_url(p.thumb_path or p.storage_path)
    return out


@router.get("/monthly-sheets")
def list_monthly_sheets(
    year: int | None = Query(None),
    month: int | None = Query(None),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(MonthlyOrderSheet)
    if year:
        query = query.filter(MonthlyOrderSheet.year == year)
    if month:
        query = query.filter(MonthlyOrderSheet.month == month)
    sheets = query.order_by(MonthlyOrderSheet.year.desc(), MonthlyOrderSheet.month.desc(), MonthlyOrderSheet.id.desc()).all()
    counts = dict(
        db.query(MonthlyOrderRow.sheet_id, func.count(MonthlyOrderRow.id))
        .group_by(MonthlyOrderRow.sheet_id)
        .all()
    )
    return {"items": [_sheet_dict(s, int(counts.get(s.id, 0))) for s in sheets]}


@router.post("/monthly-sheets", status_code=201)
def create_monthly_sheet(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    year = int(payload.get("year") or _utcnow().year)
    month = int(payload.get("month") or _utcnow().month)
    if month < 1 or month > 12:
        raise HTTPException(status_code=422, detail="month must be between 1 and 12")
    title = str(payload.get("title") or "").strip() or f"{MONTH_NAMES[month]} {year} Order Status"
    custom_cols = payload.get("custom_columns")
    if not isinstance(custom_cols, list):
        custom_cols = []

    sheet = MonthlyOrderSheet(
        year=year,
        month=month,
        title=title,
        custom_columns_json=json.dumps(custom_cols, ensure_ascii=False),
        notes=str(payload.get("notes") or "").strip(),
        created_by_uid=actor.uid,
        created_by_name=actor.name,
    )
    db.add(sheet)
    db.flush()

    copy_id = payload.get("copy_from_sheet_id")
    copied = 0
    if copy_id:
        src_sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == int(copy_id)).one_or_none()
        if src_sheet is not None:
            if not custom_cols:
                sheet.custom_columns_json = src_sheet.custom_columns_json
            src_rows = (
                db.query(MonthlyOrderRow)
                .filter(MonthlyOrderRow.sheet_id == src_sheet.id)
                .order_by(MonthlyOrderRow.row_order.asc(), MonthlyOrderRow.id.asc())
                .all()
            )
            for idx, sr in enumerate(src_rows):
                db.add(
                    MonthlyOrderRow(
                        sheet_id=sheet.id,
                        row_order=idx + 1,
                        model_id=sr.model_id,
                        model_no=sr.model_no,
                        image_url=sr.image_url,
                        quantity=sr.quantity,
                        order_date=sr.order_date,
                        material_dispatch_date=sr.material_dispatch_date,
                        received_designs=sr.received_designs,
                        sent_pieces=sr.sent_pieces,
                        sent_pieces_date=sr.sent_pieces_date,
                        delivery_date=sr.delivery_date,
                        delivery_status=sr.delivery_status,
                        factory_pax=sr.factory_pax,
                        costing_by=sr.costing_by,
                        costing_id=sr.costing_id,
                        remarks=sr.remarks,
                        extra_cols_json=sr.extra_cols_json,
                        updated_by_name=actor.name,
                    )
                )
                copied += 1

    write_audit_log(db, actor, "Monthly sheet created", f"{sheet.title} ({copied} copied rows)", request.client.host if request.client else "")
    db.commit()
    db.refresh(sheet)
    return {"sheet": _sheet_dict(sheet, copied)}


@router.patch("/monthly-sheets/{sheet_id}")
def update_monthly_sheet(
    sheet_id: int,
    payload: dict[str, Any] = Body(...),
    _actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == sheet_id).one_or_none()
    if sheet is None:
        raise HTTPException(status_code=404, detail="Monthly sheet not found")
    if "title" in payload and payload["title"] is not None:
        sheet.title = str(payload["title"]).strip() or sheet.title
    if "notes" in payload and payload["notes"] is not None:
        sheet.notes = str(payload["notes"]).strip()
    if "year" in payload and payload["year"]:
        sheet.year = int(payload["year"])
    if "month" in payload and payload["month"]:
        m = int(payload["month"])
        if 1 <= m <= 12:
            sheet.month = m
    if "custom_columns" in payload and isinstance(payload["custom_columns"], list):
        clean_cols = []
        for c in payload["custom_columns"]:
            if isinstance(c, dict) and str(c.get("label") or "").strip():
                key = str(c.get("key") or "").strip() or re.sub(r"[^a-z0-9_]+", "_", str(c.get("label")).lower()).strip("_")
                if key:
                    clean_cols.append(
                        {
                            "key": key,
                            "label": str(c["label"]).strip(),
                            "type": str(c.get("type") or "text") if c.get("type") in {"text", "number", "date"} else "text",
                        }
                    )
        sheet.custom_columns_json = json.dumps(clean_cols, ensure_ascii=False)
    sheet.updated_at = _utcnow()
    db.commit()
    db.refresh(sheet)
    cnt = db.query(func.count(MonthlyOrderRow.id)).filter(MonthlyOrderRow.sheet_id == sheet.id).scalar() or 0
    return {"sheet": _sheet_dict(sheet, int(cnt))}


@router.delete("/monthly-sheets/{sheet_id}")
def delete_monthly_sheet(
    sheet_id: int,
    request: Request,
    actor: User = Depends(require_perm("excel:import")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == sheet_id).one_or_none()
    if sheet is None:
        raise HTTPException(status_code=404, detail="Monthly sheet not found")
    title = sheet.title
    db.query(MonthlyOrderRow).filter(MonthlyOrderRow.sheet_id == sheet.id).delete(synchronize_session=False)
    db.delete(sheet)
    write_audit_log(db, actor, "Monthly sheet deleted", title, request.client.host if request.client else "")
    db.commit()
    return {"deleted": sheet_id}


@router.get("/monthly-sheets/{sheet_id}/rows")
def list_monthly_sheet_rows(
    sheet_id: int,
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    date_field: str = Query("order_date"),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    limit: int = Query(500, ge=1, le=2000),
    offset: int = Query(0, ge=0),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == sheet_id).one_or_none()
    if sheet is None:
        raise HTTPException(status_code=404, detail="Monthly sheet not found")

    query = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.sheet_id == sheet_id)
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                MonthlyOrderRow.model_no.ilike(pat),
                MonthlyOrderRow.factory_pax.ilike(pat),
                MonthlyOrderRow.costing_by.ilike(pat),
                MonthlyOrderRow.received_designs.ilike(pat),
                MonthlyOrderRow.sent_pieces.ilike(pat),
                MonthlyOrderRow.remarks.ilike(pat),
                MonthlyOrderRow.extra_cols_json.ilike(pat),
            )
        )
    if model_no:
        query = query.filter(MonthlyOrderRow.model_no.ilike(f"%{model_no.strip()}%"))

    col_map = {
        "order_date": MonthlyOrderRow.order_date,
        "material_dispatch_date": MonthlyOrderRow.material_dispatch_date,
        "sent_pieces_date": MonthlyOrderRow.sent_pieces_date,
        "delivery_date": MonthlyOrderRow.delivery_date,
    }
    col = col_map.get(date_field)
    if col is not None:
        if from_date:
            query = query.filter(col >= from_date.strip())
        if to_date:
            query = query.filter(col <= to_date.strip())

    total = query.count()
    rows = query.order_by(MonthlyOrderRow.row_order.asc(), MonthlyOrderRow.id.asc()).offset(offset).limit(limit).all()
    tmap = _thumb_map_for_rows(db, rows)
    return {
        "sheet": _sheet_dict(sheet, total),
        "items": [_monthly_row_dict(r, thumb_map=tmap) for r in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


def _apply_row_fields(db: Session, row: MonthlyOrderRow, payload: dict[str, Any], actor_name: str) -> None:
    if "model_no" in payload:
        mno = str(payload.get("model_no") or "").strip()
        model = _find_model(db, mno) if mno else None
        row.model_id = model.id if model else None
        row.model_no = model.model_no if model else mno
        if model is not None and not payload.get("image_url"):
            row.image_url = _primary_photo_url_for_model(db, model.id)
    if "image_url" in payload and payload["image_url"] is not None:
        row.image_url = str(payload["image_url"]).strip()
    for text_field in ("quantity", "received_designs", "sent_pieces", "delivery_status", "factory_pax", "costing_by", "remarks"):
        if text_field in payload and payload[text_field] is not None:
            setattr(row, text_field, str(payload[text_field]))
    for date_field in ("order_date", "material_dispatch_date", "delivery_date"):
        if date_field in payload and payload[date_field] is not None:
            raw_d = str(payload[date_field]).strip()
            setattr(row, date_field, _norm_date(raw_d) or raw_d)
    if "sent_pieces_date" in payload and payload["sent_pieces_date"] is not None:
        row.sent_pieces_date = _norm_date(payload["sent_pieces_date"])
    elif "sent_pieces" in payload:
        extracted_dt = _norm_date(row.sent_pieces)
        if extracted_dt:
            row.sent_pieces_date = extracted_dt
    if "costing_id" in payload:
        row.costing_id = int(payload["costing_id"]) if payload["costing_id"] else None
    if "extra_cols" in payload and isinstance(payload["extra_cols"], dict):
        cur = _parse_json_dict(row.extra_cols_json)
        for k, v in payload["extra_cols"].items():
            cur[str(k)] = "" if v is None else v
        row.extra_cols_json = json.dumps(cur, ensure_ascii=False)
    row.updated_by_name = actor_name
    row.updated_at = _utcnow()


@router.post("/monthly-sheets/{sheet_id}/rows", status_code=201)
def create_monthly_sheet_row(
    sheet_id: int,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == sheet_id).one_or_none()
    if sheet is None:
        raise HTTPException(status_code=404, detail="Monthly sheet not found")
    max_ord = db.query(func.coalesce(func.max(MonthlyOrderRow.row_order), 0)).filter(MonthlyOrderRow.sheet_id == sheet_id).scalar() or 0
    row = MonthlyOrderRow(sheet_id=sheet_id, row_order=int(max_ord) + 1)
    _apply_row_fields(db, row, payload, actor.name)
    sheet.updated_at = _utcnow()
    db.add(row)
    db.commit()
    db.refresh(row)
    return {"row": _monthly_row_dict(row, db)}


@router.patch("/monthly-sheets/{sheet_id}/rows/{row_id}")
def update_monthly_sheet_row(
    sheet_id: int,
    row_id: int,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    row = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id == row_id, MonthlyOrderRow.sheet_id == sheet_id).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Monthly row not found")
    _apply_row_fields(db, row, payload, actor.name)
    sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == sheet_id).one_or_none()
    if sheet is not None:
        sheet.updated_at = _utcnow()
    db.commit()
    db.refresh(row)
    return {"row": _monthly_row_dict(row, db)}


@router.delete("/monthly-sheets/{sheet_id}/rows/{row_id}")
def delete_monthly_sheet_row(
    sheet_id: int,
    row_id: int,
    _actor: User = Depends(require_perm("orders:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    deleted = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id == row_id, MonthlyOrderRow.sheet_id == sheet_id).delete(synchronize_session=False)
    if not deleted:
        db.commit()
        raise HTTPException(status_code=404, detail="Monthly row not found")
    db.commit()
    return {"deleted": row_id}


@router.post("/monthly-sheets/{sheet_id}/import")
async def import_monthly_sheet_excel(
    sheet_id: int,
    request: Request,
    file: UploadFile = File(...),
    actor: User = Depends(require_perm("excel:import")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    from openpyxl import load_workbook

    sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == sheet_id).one_or_none()
    if sheet is None:
        raise HTTPException(status_code=404, detail="Monthly sheet not found")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty file")
    if len(raw_bytes) > 30 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Excel file exceeds 30 MB limit")

    filename = file.filename or "monthly.xlsx"
    if filename.lower().endswith(".csv"):
        reader = csv.reader(io.StringIO(raw_bytes.decode("utf-8-sig", errors="replace")))
        all_rows = [tuple(r) for r in reader]
    else:
        wb = load_workbook(io.BytesIO(raw_bytes), read_only=True, data_only=True)
        ws = wb.active
        all_rows = list(ws.iter_rows(values_only=True))

    if not all_rows:
        raise HTTPException(status_code=400, detail="No rows found in uploaded file")

    alias_lookup = {a: k for k, aliases in MONTHLY_IMPORT_ALIASES.items() for a in aliases}
    header_idx = 0
    best_hits = -1
    for idx, row in enumerate(all_rows[:20]):
        hits = sum(1 for c in row if _norm_header(c) in alias_lookup)
        if hits > best_hits:
            best_hits = hits
            header_idx = idx
    headers = [str(h).strip() if h is not None else "" for h in all_rows[header_idx]]
    while headers and not headers[-1]:
        headers.pop()

    existing_custom = _parse_json_list(sheet.custom_columns_json)
    custom_keys = {c.get("key") for c in existing_custom if isinstance(c, dict)}
    col_targets: list[tuple[str, bool]] = []  # (key, is_standard)
    for idx, h in enumerate(headers):
        nh = _norm_header(h)
        if nh in {"model image", "image", "photo", "picture"}:
            col_targets.append(("__skip_image__", True))
            continue
        std_key = alias_lookup.get(nh)
        if std_key:
            col_targets.append((std_key, True))
        else:
            ckey = re.sub(r"[^a-z0-9_]+", "_", nh).strip("_") or f"col_{idx + 1}"
            if ckey not in custom_keys and h:
                custom_keys.add(ckey)
                existing_custom.append({"key": ckey, "label": h, "type": "text"})
            col_targets.append((ckey, False))

    sheet.custom_columns_json = json.dumps(existing_custom, ensure_ascii=False)
    models_by_lower = {m.model_no.lower(): m for m in db.query(Model).all()}
    max_ord = int(db.query(func.coalesce(func.max(MonthlyOrderRow.row_order), 0)).filter(MonthlyOrderRow.sheet_id == sheet_id).scalar() or 0)
    inserted = 0

    for values in all_rows[header_idx + 1 :]:
        if not values or all(v is None or str(v).strip() == "" for v in values):
            continue
        payload: dict[str, Any] = {}
        extra: dict[str, Any] = {}
        for idx, (target, is_std) in enumerate(col_targets):
            if idx >= len(values) or target == "__skip_image__":
                continue
            val = values[idx]
            if val is None:
                continue
            sval = str(int(val)) if isinstance(val, float) and val.is_integer() else str(val).strip()
            if hasattr(val, "isoformat"):
                sval = _norm_date(val) or str(val)
            if not sval:
                continue
            if is_std:
                payload[target] = sval
            else:
                extra[target] = sval
        max_ord += 1
        mno = str(payload.get("model_no") or "").strip()
        model = models_by_lower.get(mno.lower()) if mno else None
        row = MonthlyOrderRow(
            sheet_id=sheet_id,
            row_order=max_ord,
            model_id=model.id if model else None,
            model_no=model.model_no if model else mno,
            image_url=_primary_photo_url_for_model(db, model.id) if model else "",
            quantity=str(payload.get("quantity") or ""),
            order_date=_norm_date(payload.get("order_date")) or str(payload.get("order_date") or ""),
            material_dispatch_date=_norm_date(payload.get("material_dispatch_date")) or str(payload.get("material_dispatch_date") or ""),
            received_designs=str(payload.get("received_designs") or ""),
            sent_pieces=str(payload.get("sent_pieces") or ""),
            sent_pieces_date=_norm_date(payload.get("sent_pieces")),
            delivery_date=_norm_date(payload.get("delivery_date")) or str(payload.get("delivery_date") or ""),
            delivery_status=str(payload.get("delivery_status") or "Estimated"),
            factory_pax=str(payload.get("factory_pax") or ""),
            costing_by=str(payload.get("costing_by") or ""),
            remarks=str(payload.get("remarks") or ""),
            extra_cols_json=json.dumps(extra, ensure_ascii=False),
            updated_by_name=actor.name,
        )
        db.add(row)
        inserted += 1

    sheet.updated_at = _utcnow()
    write_audit_log(db, actor, "Monthly sheet imported", f"{sheet.title} · {inserted} row(s) from {filename}", request.client.host if request.client else "")
    db.commit()
    return {"inserted": inserted, "sheet_id": sheet_id}


@router.get("/monthly-sheets/{sheet_id}/export")
def export_monthly_sheet_excel(
    sheet_id: int,
    include_images: bool = Query(True),
    _actor: User = Depends(require_perm("reports:export")),
    db: Session = Depends(get_db),
) -> Response:
    from openpyxl import Workbook
    from openpyxl.drawing.image import Image as XLImage
    from openpyxl.styles import Font

    sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == sheet_id).one_or_none()
    if sheet is None:
        raise HTTPException(status_code=404, detail="Monthly sheet not found")

    rows = (
        db.query(MonthlyOrderRow)
        .filter(MonthlyOrderRow.sheet_id == sheet_id)
        .order_by(MonthlyOrderRow.row_order.asc(), MonthlyOrderRow.id.asc())
        .all()
    )
    custom_cols = [c for c in _parse_json_list(sheet.custom_columns_json) if isinstance(c, dict)]

    wb = Workbook()
    ws = wb.active
    ws.title = re.sub(r"[\[\]:*?/\\]", "-", sheet.title)[:31] or "Monthly Orders"
    ws.freeze_panes = "A2"

    headers = [
        "Model Number",
        *(["Model Image"] if include_images else []),
        "Quantity / Requirement",
        "Order Date",
        "Material Dispatch Date",
        "Received Designs",
        "Sent Pieces / Quantity and Date",
        "Estimated / Confirmed Delivery Date",
        "Delivery Type",
        "Factory / Name / Pax",
        "Costing By",
        "Remarks",
        *[str(c.get("label") or c.get("key") or "Extra") for c in custom_cols],
    ]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)

    storage_root = _get_storage_root()
    mids = list({r.model_id for r in rows if r.model_id})
    photo_by_mid: dict[int, Photo] = {}
    if include_images and mids:
        for p in db.query(Photo).filter(Photo.model_id.in_(mids)).order_by(Photo.sort_order.asc(), Photo.id.asc()).all():
            if p.model_id not in photo_by_mid:
                photo_by_mid[p.model_id] = p

    img_bufs: list[io.BytesIO] = []
    for r_idx, row in enumerate(rows, start=2):
        extras = _parse_json_dict(row.extra_cols_json)
        vals = [
            sanitize_excel_cell(row.model_no or ""),
            *([" "] if include_images else []),
            sanitize_excel_cell(row.quantity or ""),
            row.order_date or "",
            row.material_dispatch_date or "",
            sanitize_excel_cell(row.received_designs or ""),
            sanitize_excel_cell(row.sent_pieces or ""),
            row.delivery_date or "",
            sanitize_excel_cell(row.delivery_status or ""),
            sanitize_excel_cell(row.factory_pax or ""),
            sanitize_excel_cell(row.costing_by or ""),
            sanitize_excel_cell(row.remarks or ""),
            *[sanitize_excel_cell(extras.get(str(c.get("key") or ""), "")) for c in custom_cols],
        ]
        ws.append(vals)
        if include_images and row.model_id and row.model_id in photo_by_mid:
            ph = photo_by_mid[row.model_id]
            src_path = ph.thumb_path or ph.storage_path
            if src_path:
                try:
                    with open_stored_image(src_path, storage_root) as img:
                        th = img.convert("RGB")
                        th.thumbnail((72, 72), Image.BILINEAR)
                        buf = io.BytesIO()
                        th.save(buf, format="JPEG", quality=75)
                        buf.seek(0)
                        img_bufs.append(buf)
                        xl_img = XLImage(buf)
                        xl_img.width = th.width
                        xl_img.height = th.height
                        ws.add_image(xl_img, f"B{r_idx}")
                        ws.row_dimensions[r_idx].height = 58
                except Exception:
                    pass

    for col_i in range(1, len(headers) + 1):
        col_letter = ws.cell(row=1, column=col_i).column_letter
        ws.column_dimensions[col_letter].width = 16 if (include_images and col_i == 2) else 20

    out = io.BytesIO()
    wb.save(out)
    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "-", sheet.title).strip("-").lower() or "monthly-order-status"
    return Response(
        content=out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={safe_name}.xlsx"},
    )
