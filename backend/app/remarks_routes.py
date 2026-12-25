"""Unified historical Remarks system across all business entities (never overwrites prior notes)."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from .auth import get_current_user, write_audit_log
from .db import RecordRemark, User, get_db

router = APIRouter(prefix="/api", tags=["remarks"])

VALID_REMARK_TYPES = {
    "general",
    "sample_sending",
    "sample_returning",
    "approval",
    "rejection",
    "update",
    "follow_up",
    "dispatch",
}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _parse_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def remark_dict(row: RecordRemark) -> dict[str, Any]:
    created_iso = row.created_at.isoformat() if row.created_at else None
    updated_iso = row.updated_at.isoformat() if row.updated_at else created_iso
    hist = _parse_json_list(row.edit_history_json)
    return {
        "id": row.id,
        "entity_type": row.entity_type,
        "entity_id": row.entity_id,
        "entity_label": row.entity_label or "",
        "remark_type": row.remark_type or "general",
        "text": row.text,
        "edit_history": hist,
        "edited": len(hist) > 0,
        "created_by_uid": row.created_by_uid or "",
        "created_by_name": row.created_by_name or "",
        "created_at": created_iso,
        "created_date": created_iso[:10] if created_iso else "",
        "created_time": created_iso[11:19] if created_iso and len(created_iso) >= 19 else "",
        "updated_by_name": row.updated_by_name or "",
        "updated_at": updated_iso,
    }


def record_remark_note(
    db: Session,
    entity_type: str,
    entity_id: Any,
    text: str,
    actor: User | None,
    remark_type: str = "general",
    entity_label: str = "",
    skip_if_duplicate_latest: bool = True,
) -> RecordRemark | None:
    """Append a historical remark entry without overwriting previous remarks."""
    clean_text = str(text or "").strip()
    if not clean_text:
        return None
    eid = str(entity_id).strip()
    if not eid:
        return None
    rtype = remark_type if remark_type in VALID_REMARK_TYPES else "general"
    if skip_if_duplicate_latest:
        latest = (
            db.query(RecordRemark)
            .filter(
                RecordRemark.entity_type == entity_type,
                RecordRemark.entity_id == eid,
                RecordRemark.remark_type == rtype,
                RecordRemark.is_deleted.is_(False),
            )
            .order_by(RecordRemark.id.desc())
            .first()
        )
        if latest is not None and (latest.text or "").strip() == clean_text:
            return latest
    obj = RecordRemark(
        entity_type=entity_type,
        entity_id=eid,
        entity_label=str(entity_label or "").strip()[:160],
        remark_type=rtype,
        text=clean_text,
        edit_history_json="[]",
        created_by_uid=actor.uid if actor else "",
        created_by_name=actor.name if actor else "System",
        updated_by_uid=actor.uid if actor else "",
        updated_by_name=actor.name if actor else "System",
        created_at=_utcnow(),
        updated_at=_utcnow(),
        is_deleted=False,
    )
    db.add(obj)
    db.flush()
    return obj


def get_remarks_map(db: Session, entity_type: str, entity_ids: list[Any]) -> dict[str, list[dict[str, Any]]]:
    """Return {str(entity_id): [remark_dict, ...]} sorted chronologically (oldest -> newest)."""
    ids = [str(x).strip() for x in entity_ids if str(x or "").strip()]
    if not ids:
        return {}
    rows = (
        db.query(RecordRemark)
        .filter(
            RecordRemark.entity_type == entity_type,
            RecordRemark.entity_id.in_(list(dict.fromkeys(ids))),
            RecordRemark.is_deleted.is_(False),
        )
        .order_by(RecordRemark.created_at.asc(), RecordRemark.id.asc())
        .all()
    )
    out: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        out.setdefault(r.entity_id, []).append(remark_dict(r))
    return out


def entity_ids_matching_remark(db: Session, entity_type: str, q: str) -> set[str]:
    """Return set of entity_ids that have a non-deleted historical remark matching q."""
    clean = (q or "").strip()
    if not clean:
        return set()
    pat = f"%{clean}%"
    rows = (
        db.query(RecordRemark.entity_id)
        .filter(
            RecordRemark.entity_type == entity_type,
            RecordRemark.is_deleted.is_(False),
            or_(RecordRemark.text.ilike(pat), RecordRemark.created_by_name.ilike(pat)),
        )
        .distinct()
        .all()
    )
    return {str(r[0]) for r in rows if r[0]}


@router.get("/remarks")
def list_remarks(
    entity_type: str | None = Query(None),
    entity_id: str | None = Query(None),
    remark_type: str | None = Query(None),
    q: str | None = Query(None),
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(RecordRemark).filter(RecordRemark.is_deleted.is_(False))
    if entity_type:
        query = query.filter(RecordRemark.entity_type == entity_type.strip())
    if entity_id:
        query = query.filter(RecordRemark.entity_id == str(entity_id).strip())
    if remark_type:
        query = query.filter(RecordRemark.remark_type == remark_type.strip())
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                RecordRemark.text.ilike(pat),
                RecordRemark.created_by_name.ilike(pat),
                RecordRemark.entity_label.ilike(pat),
            )
        )
    total = query.count()
    rows = (
        query.order_by(RecordRemark.created_at.desc(), RecordRemark.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    return {
        "items": [remark_dict(r) for r in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@router.get("/remarks/batch")
def batch_remarks_summary(
    entity_type: str = Query(...),
    entity_ids: str = Query(""),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    ids = [x.strip() for x in (entity_ids or "").split(",") if x.strip()]
    if not ids:
        return {"counts": {}, "latest": {}}
    rows = (
        db.query(RecordRemark)
        .filter(
            RecordRemark.entity_type == entity_type.strip(),
            RecordRemark.entity_id.in_(ids[:1000]),
            RecordRemark.is_deleted.is_(False),
        )
        .order_by(RecordRemark.created_at.desc(), RecordRemark.id.desc())
        .all()
    )
    counts: dict[str, int] = {}
    latest: dict[str, dict[str, Any]] = {}
    for r in rows:
        counts[r.entity_id] = counts.get(r.entity_id, 0) + 1
        if r.entity_id not in latest:
            latest[r.entity_id] = remark_dict(r)
    return {"counts": counts, "latest": latest}


@router.post("/remarks", status_code=201)
def create_remark(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    entity_type = str(payload.get("entity_type") or "").strip()
    entity_id = str(payload.get("entity_id") or "").strip()
    entity_label = str(payload.get("entity_label") or "").strip()
    remark_type = str(payload.get("remark_type") or "general").strip().lower()
    text = str(payload.get("text") or "").strip()
    if not entity_type or not entity_id:
        raise HTTPException(status_code=422, detail="entity_type and entity_id are required")
    if not text:
        raise HTTPException(status_code=422, detail="Remark text cannot be empty")
    obj = record_remark_note(
        db,
        entity_type=entity_type,
        entity_id=entity_id,
        text=text,
        actor=actor,
        remark_type=remark_type,
        entity_label=entity_label,
        skip_if_duplicate_latest=False,
    )
    write_audit_log(
        db,
        actor,
        "Remark added",
        f"{entity_type} · {entity_label or entity_id}: {text[:80]}",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(obj)
    return {"remark": remark_dict(obj)}


@router.patch("/remarks/{remark_id}")
def update_remark(
    remark_id: int,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    obj = db.query(RecordRemark).filter(RecordRemark.id == remark_id, RecordRemark.is_deleted.is_(False)).one_or_none()
    if obj is None:
        raise HTTPException(status_code=404, detail="Remark not found")
    new_text = str(payload.get("text") or "").strip()
    if not new_text:
        raise HTTPException(status_code=422, detail="Remark text cannot be empty")
    now = _utcnow()
    if new_text != (obj.text or "").strip():
        hist = _parse_json_list(obj.edit_history_json)
        hist.append(
            {
                "previous_text": obj.text,
                "edited_by_uid": actor.uid,
                "edited_by_name": actor.name,
                "edited_at": now.isoformat(),
            }
        )
        obj.edit_history_json = json.dumps(hist, ensure_ascii=False)
        obj.text = new_text
    if "remark_type" in payload and str(payload["remark_type"]).strip() in VALID_REMARK_TYPES:
        obj.remark_type = str(payload["remark_type"]).strip()
    obj.updated_by_uid = actor.uid
    obj.updated_by_name = actor.name
    obj.updated_at = now
    write_audit_log(
        db,
        actor,
        "Remark edited",
        f"{obj.entity_type} · {obj.entity_label or obj.entity_id}: {new_text[:80]}",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(obj)
    return {"remark": remark_dict(obj)}


@router.delete("/remarks/{remark_id}")
def delete_remark(
    remark_id: int,
    request: Request,
    actor: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    obj = db.query(RecordRemark).filter(RecordRemark.id == remark_id, RecordRemark.is_deleted.is_(False)).one_or_none()
    if obj is None:
        raise HTTPException(status_code=404, detail="Remark not found")
    now = _utcnow()
    obj.is_deleted = True
    obj.deleted_at = now
    obj.deleted_by_name = actor.name

    from .recycle_bin import move_to_recycle_bin

    bin_item = move_to_recycle_bin(
        db,
        item_type="remark_note",
        original_id=str(obj.id),
        item_name=f"Remark: {(obj.text or '')[:60]}",
        section="Remarks History",
        original_location=f"{obj.entity_type} · {obj.entity_label or obj.entity_id}",
        snapshot={"remark_id": obj.id, "entity_type": obj.entity_type, "entity_id": obj.entity_id, "text": obj.text},
        actor=actor,
    )
    write_audit_log(
        db,
        actor,
        "Remark moved to Recycle Bin",
        f"{obj.entity_type} · {obj.entity_label or obj.entity_id}",
        request.client.host if request.client else "",
    )
    db.commit()
    return {"deleted": remark_id, "recycle_bin_id": bin_item.id}
