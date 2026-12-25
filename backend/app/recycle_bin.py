"""Database-backed Recently Deleted / Recycle Bin with 30-day retention, restoration to original location, and permanent deletion."""
from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from .auth import get_current_user, require_perm, write_audit_log
from .db import (
    CostingPaper,
    CostingRecord,
    CostingWorkItem,
    CustomFieldConfig,
    Dispatch,
    ExcelRecord,
    Model,
    MonthlyOrderRow,
    MonthlyOrderSheet,
    MonthlyRowSentEntry,
    Order,
    OrderFollowUp,
    Photo,
    PricingRecord,
    RecordRemark,
    RecycleBinItem,
    SampleDispatch,
    User,
    get_db,
)
from .storage import delete_photo_assets, storage_url

router = APIRouter(prefix="/api", tags=["recycle-bin"])

RETENTION_DAYS = 30
_STORAGE_ROOT_REF: Path | None = None
_last_auto_purge_ts = 0.0
_purge_lock = threading.Lock()


def configure_recycle_bin(storage_root: Path) -> None:
    global _STORAGE_ROOT_REF
    _STORAGE_ROOT_REF = storage_root


def _storage_root() -> Path:
    return _STORAGE_ROOT_REF or (Path(__file__).resolve().parents[1] / "storage").resolve()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _parse_json_dict(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _parse_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def move_to_recycle_bin(
    db: Session,
    *,
    item_type: str,
    original_id: str,
    item_name: str,
    section: str,
    snapshot: dict[str, Any],
    actor: User | None,
    original_year: int | None = None,
    original_month: int | None = None,
    original_parent_id: int | None = None,
    original_location: str = "",
    image_preview_url: str = "",
    asset_refs: list[dict[str, str]] | None = None,
) -> RecycleBinItem:
    now = _utcnow()
    item = RecycleBinItem(
        item_type=item_type,
        original_id=str(original_id or ""),
        item_name=str(item_name or item_type)[:240],
        section=str(section or "Excel Manager"),
        original_year=original_year,
        original_month=original_month,
        original_parent_id=original_parent_id,
        original_location=str(original_location or ""),
        image_preview_url=str(image_preview_url or ""),
        snapshot_json=json.dumps(snapshot, ensure_ascii=False, default=str),
        asset_refs_json=json.dumps(asset_refs or [], ensure_ascii=False),
        status="deleted",
        deleted_by_uid=actor.uid if actor else "",
        deleted_by_name=actor.name if actor else "System",
        deleted_at=now,
        expires_at=now + timedelta(days=RETENTION_DAYS),
    )
    db.add(item)
    db.flush()
    return item


def _bin_item_dict(item: RecycleBinItem) -> dict[str, Any]:
    now = _utcnow()
    del_dt = _as_utc(item.deleted_at) or now
    exp_dt = _as_utc(item.expires_at) or (del_dt + timedelta(days=RETENTION_DAYS))
    rest_dt = _as_utc(item.restored_at)
    purg_dt = _as_utc(item.purged_at)
    days_left = max(0, int((exp_dt - now).total_seconds() // 86400) + (1 if (exp_dt - now).total_seconds() > 0 else 0)) if item.status == "deleted" else 0
    return {
        "id": item.id,
        "item_type": item.item_type,
        "original_id": item.original_id or "",
        "item_name": item.item_name,
        "section": item.section,
        "original_year": item.original_year,
        "original_month": item.original_month,
        "original_parent_id": item.original_parent_id,
        "original_location": item.original_location or "",
        "image_preview_url": item.image_preview_url or "",
        "status": item.status,
        "deleted_by_name": item.deleted_by_name or "",
        "deleted_at": del_dt.isoformat(),
        "deleted_date": del_dt.strftime("%Y-%m-%d"),
        "deleted_time": del_dt.strftime("%H:%M:%S"),
        "expires_at": exp_dt.isoformat(),
        "days_remaining": days_left,
        "restored_by_name": item.restored_by_name or "",
        "restored_at": rest_dt.isoformat() if rest_dt else None,
        "purged_by_name": item.purged_by_name or "",
        "purged_at": purg_dt.isoformat() if purg_dt else None,
    }


def _cleanup_asset_refs(db: Session, asset_refs: list[dict[str, Any]], storage_root: Path) -> None:
    """Permanently delete disk/Cloudinary files ONLY if no active Photo/Sample/Paper references them."""
    for ref in asset_refs or []:
        if not isinstance(ref, dict):
            continue
        kind = ref.get("kind")
        if kind == "photo":
            sp = str(ref.get("storage_path") or "")
            tp = str(ref.get("thumb_path") or "")
            pid = str(ref.get("cloudinary_public_id") or "")
            still_used = bool(sp and db.query(Photo.id).filter(Photo.storage_path == sp).first())
            if not still_used:
                delete_photo_assets(sp, tp, pid, storage_root)
        elif kind == "sample_image":
            fname = Path(str(ref.get("filename") or "")).name
            if fname and not db.query(SampleDispatch.id).filter(SampleDispatch.sent_sample_image_path == fname).first():
                sroot = (storage_root / "samples").resolve()
                target = (sroot / fname).resolve()
                if target.is_relative_to(sroot) and target.is_file():
                    try:
                        target.unlink()
                    except OSError:
                        pass
        elif kind == "costing_paper_file":
            fname = Path(str(ref.get("filename") or "")).name
            if fname:
                proot = (storage_root / "costing_papers").resolve()
                target = (proot / fname).resolve()
                if target.is_relative_to(proot) and target.is_file():
                    try:
                        target.unlink()
                    except OSError:
                        pass


def _hard_delete_bin_item(db: Session, item: RecycleBinItem, actor_name: str, actor_uid: str, storage_root: Path) -> None:
    """Permanently remove the underlying soft-deleted DB rows and unreferenced files, keeping a purged history record."""
    snap = _parse_json_dict(item.snapshot_json)
    if item.item_type == "monthly_sheet":
        sid = snap.get("sheet_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        if sid:
            db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.sheet_id == int(sid)).delete(synchronize_session=False)
            db.query(MonthlyOrderRow).filter(MonthlyOrderRow.sheet_id == int(sid)).delete(synchronize_session=False)
            db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == int(sid)).delete(synchronize_session=False)
    elif item.item_type == "monthly_row":
        rid = snap.get("row_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        if rid:
            db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.row_id == int(rid)).delete(synchronize_session=False)
            db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id == int(rid)).delete(synchronize_session=False)
    elif item.item_type == "sent_entry":
        eid = snap.get("entry_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        if eid:
            db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.id == int(eid)).delete(synchronize_session=False)
    elif item.item_type == "remark_note":
        rid = snap.get("remark_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        if rid:
            db.query(RecordRemark).filter(RecordRemark.id == int(rid)).delete(synchronize_session=False)

    _cleanup_asset_refs(db, _parse_json_list(item.asset_refs_json), storage_root)
    item.status = "purged"
    item.purged_by_uid = actor_uid
    item.purged_by_name = actor_name
    item.purged_at = _utcnow()
    item.snapshot_json = "{}"
    item.asset_refs_json = "[]"


def purge_expired_recycle_bin(db: Session, storage_root: Path | None = None, force: bool = False) -> int:
    global _last_auto_purge_ts
    now_mono = time.monotonic()
    with _purge_lock:
        if not force and (now_mono - _last_auto_purge_ts) < 300:
            return 0
        _last_auto_purge_ts = now_mono
    sroot = storage_root or _storage_root()
    now = _utcnow()
    expired = (
        db.query(RecycleBinItem)
        .filter(RecycleBinItem.status == "deleted", RecycleBinItem.expires_at <= now)
        .all()
    )
    if not expired:
        return 0
    for item in expired:
        _hard_delete_bin_item(db, item, "System (30-day auto-expiry)", "", sroot)
    write_audit_log(db, None, "Recycle Bin auto-purge", f"Permanently removed {len(expired)} expired item(s) (>30 days)")
    db.commit()
    return len(expired)


def _sync_row_sent_summary(db: Session, row: MonthlyOrderRow) -> None:
    from .excel_export import format_sent_entry_line

    entries = (
        db.query(MonthlyRowSentEntry)
        .filter(MonthlyRowSentEntry.row_id == row.id, MonthlyRowSentEntry.is_deleted.is_(False))
        .order_by(MonthlyRowSentEntry.sent_date.asc(), MonthlyRowSentEntry.sort_order.asc(), MonthlyRowSentEntry.id.asc())
        .all()
    )
    if entries:
        row.sent_pieces = "\n".join(format_sent_entry_line(e.quantity, e.unit, e.sent_date) for e in entries)
        dates = [e.sent_date for e in entries if e.sent_date]
        row.sent_pieces_date = max(dates) if dates else ""
    else:
        row.sent_pieces = ""
        row.sent_pieces_date = ""


def _restore_bin_item(db: Session, item: RecycleBinItem, actor: User, storage_root: Path) -> str:
    """Restore a single RecycleBinItem back to its original location. Returns a short status message."""
    if item.status != "deleted":
        raise HTTPException(status_code=409, detail=f"Item is already {item.status}")
    snap = _parse_json_dict(item.snapshot_json)
    t = item.item_type

    if t == "monthly_sheet":
        sid = snap.get("sheet_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == int(sid)).one_or_none() if sid else None
        if sheet is not None:
            sheet.is_deleted = False
            sheet.deleted_at = None
            sheet.deleted_by_uid = ""
            sheet.deleted_by_name = ""
            row_ids = snap.get("row_ids") or []
            entry_ids = snap.get("entry_ids") or []
            if row_ids:
                db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id.in_(row_ids)).update(
                    {MonthlyOrderRow.is_deleted: False, MonthlyOrderRow.deleted_at: None, MonthlyOrderRow.deleted_by_uid: "", MonthlyOrderRow.deleted_by_name: ""},
                    synchronize_session=False,
                )
            else:
                db.query(MonthlyOrderRow).filter(MonthlyOrderRow.sheet_id == sheet.id).update(
                    {MonthlyOrderRow.is_deleted: False, MonthlyOrderRow.deleted_at: None, MonthlyOrderRow.deleted_by_uid: "", MonthlyOrderRow.deleted_by_name: ""},
                    synchronize_session=False,
                )
            if entry_ids:
                db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.id.in_(entry_ids)).update(
                    {MonthlyRowSentEntry.is_deleted: False, MonthlyRowSentEntry.deleted_at: None, MonthlyRowSentEntry.deleted_by_uid: "", MonthlyRowSentEntry.deleted_by_name: ""},
                    synchronize_session=False,
                )
            msg = f"Restored monthly folder '{sheet.title}'"
        else:
            raise HTTPException(status_code=404, detail="Original monthly sheet record no longer exists")

    elif t == "monthly_row":
        rid = snap.get("row_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        row = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id == int(rid)).one_or_none() if rid else None
        if row is not None:
            parent = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == row.sheet_id).one_or_none()
            if parent is not None and parent.is_deleted:
                parent.is_deleted = False
                parent.deleted_at = None
            row.is_deleted = False
            row.deleted_at = None
            row.deleted_by_uid = ""
            row.deleted_by_name = ""
            entry_ids = snap.get("entry_ids") or []
            if entry_ids:
                db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.id.in_(entry_ids)).update(
                    {MonthlyRowSentEntry.is_deleted: False, MonthlyRowSentEntry.deleted_at: None, MonthlyRowSentEntry.deleted_by_uid: "", MonthlyRowSentEntry.deleted_by_name: ""},
                    synchronize_session=False,
                )
            _sync_row_sent_summary(db, row)
            msg = f"Restored row '{row.model_no or row.id}' to {item.original_location}"
        else:
            raise HTTPException(status_code=404, detail="Original row record no longer exists")

    elif t == "monthly_column":
        sheet_id = item.original_parent_id or snap.get("sheet_id")
        col_def = snap.get("column") or {}
        values_by_row = snap.get("values_by_row") or {}
        insert_index = snap.get("index")
        sheet = db.query(MonthlyOrderSheet).filter(MonthlyOrderSheet.id == int(sheet_id)).one_or_none() if sheet_id else None
        if sheet is None:
            raise HTTPException(status_code=404, detail="Original monthly sheet no longer exists")
        from .erp_routes import _effective_sheet_columns

        cols = _effective_sheet_columns(sheet)
        col_key = str(col_def.get("key") or "")
        if not any(str(c.get("key")) == col_key for c in cols):
            if isinstance(insert_index, int) and 0 <= insert_index <= len(cols):
                cols.insert(insert_index, col_def)
            else:
                cols.append(col_def)
        sheet.columns_config_json = json.dumps(cols, ensure_ascii=False)
        if not col_def.get("is_standard", False):
            customs = _parse_json_list(sheet.custom_columns_json)
            if not any(str(c.get("key")) == col_key for c in customs if isinstance(c, dict)):
                customs.append({"key": col_key, "label": col_def.get("label", col_key), "type": col_def.get("type", "text")})
                sheet.custom_columns_json = json.dumps(customs, ensure_ascii=False)
        for rid_str, val in values_by_row.items():
            if not str(rid_str).isdigit():
                continue
            r = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id == int(rid_str), MonthlyOrderRow.sheet_id == sheet.id).one_or_none()
            if r is None:
                continue
            if col_def.get("is_standard") and hasattr(r, col_key):
                setattr(r, col_key, val)
            else:
                extras = _parse_json_dict(r.extra_cols_json)
                extras[col_key] = val
                r.extra_cols_json = json.dumps(extras, ensure_ascii=False)
        msg = f"Restored column '{col_def.get('label', col_key)}' to {sheet.title}"

    elif t == "sent_entry":
        eid = snap.get("entry_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        entry = db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.id == int(eid)).one_or_none() if eid else None
        if entry is None:
            raise HTTPException(status_code=404, detail="Original Sent PCS entry no longer exists")
        parent_row = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.id == entry.row_id).one_or_none()
        if parent_row is not None and parent_row.is_deleted:
            parent_row.is_deleted = False
            parent_row.deleted_at = None
        entry.is_deleted = False
        entry.deleted_at = None
        entry.deleted_by_uid = ""
        entry.deleted_by_name = ""
        if parent_row is not None:
            _sync_row_sent_summary(db, parent_row)
        msg = f"Restored Sent PCS entry '{item.item_name}'"

    elif t == "remark_note":
        rid = snap.get("remark_id") or (int(item.original_id) if str(item.original_id).isdigit() else None)
        rem = db.query(RecordRemark).filter(RecordRemark.id == int(rid)).one_or_none() if rid else None
        if rem is None:
            raise HTTPException(status_code=404, detail="Original remark record no longer exists")
        rem.is_deleted = False
        rem.deleted_at = None
        rem.deleted_by_name = ""
        msg = "Restored remark to history"

    elif t == "model":
        m_data = snap.get("model") or {}
        mno = str(m_data.get("model_no") or "").strip()
        if not mno:
            raise HTTPException(status_code=400, detail="Snapshot missing model_no")
        if db.query(Model.id).filter(func.lower(Model.model_no) == mno.lower()).first():
            raise HTTPException(status_code=409, detail=f"Model '{mno}' already exists in Model Library")
        qr_id = str(m_data.get("qr_id") or "")
        if not qr_id or db.query(Model.id).filter(Model.qr_id == qr_id).first():
            import uuid

            qr_id = "YNQR-" + uuid.uuid4().hex[:12].upper()
        new_model = Model(
            model_no=mno,
            name=m_data.get("name") or mno,
            category=m_data.get("category") or "",
            maker=m_data.get("maker") or "",
            material=m_data.get("material") or "",
            cost=float(m_data.get("cost") or 0.0),
            description=m_data.get("description") or "",
            remarks=m_data.get("remarks") or "",
            ai_metadata_json=m_data.get("ai_metadata_json") or "",
            qr_id=qr_id,
            model_date=m_data.get("model_date") or "",
            version=int(m_data.get("version") or 1),
        )
        db.add(new_model)
        db.flush()
        restored_photos: list[Photo] = []
        for p_data in snap.get("photos") or []:
            ph = Photo(
                model_id=new_model.id,
                sort_order=int(p_data.get("sort_order") or 0),
                storage_path=p_data.get("storage_path") or "",
                thumb_path=p_data.get("thumb_path") or "",
                cloudinary_public_id=p_data.get("cloudinary_public_id") or "",
                image_sha256=p_data.get("image_sha256") or "",
                embedding_json=p_data.get("embedding_json") or "",
                embedding_engine=p_data.get("embedding_engine") or "",
            )
            db.add(ph)
            restored_photos.append(ph)
        db.flush()
        try:
            from . import rag
            from .main import invalidate_photo_matrix_cache

            invalidate_photo_matrix_cache()
            rag.index_models_rag([(new_model, restored_photos)], storage_root, db_session=db)
        except Exception:
            pass
        msg = f"Restored model '{mno}' with {len(restored_photos)} photo(s)"

    elif t == "model_photo":
        p_data = snap.get("photo") or {}
        model = None
        if snap.get("model_no"):
            model = db.query(Model).filter(func.lower(Model.model_no) == str(snap["model_no"]).lower()).first()
        if model is None and p_data.get("model_id"):
            model = db.query(Model).filter(Model.id == int(p_data["model_id"])).one_or_none()
        if model is None:
            raise HTTPException(status_code=404, detail="Parent model no longer exists. Restore the model first.")
        ph = Photo(
            model_id=model.id,
            sort_order=int(p_data.get("sort_order") or 0),
            storage_path=p_data.get("storage_path") or "",
            thumb_path=p_data.get("thumb_path") or "",
            cloudinary_public_id=p_data.get("cloudinary_public_id") or "",
            image_sha256=p_data.get("image_sha256") or "",
            embedding_json=p_data.get("embedding_json") or "",
            embedding_engine=p_data.get("embedding_engine") or "",
        )
        db.add(ph)
        db.flush()
        try:
            from . import rag
            from .main import invalidate_photo_matrix_cache

            invalidate_photo_matrix_cache()
            all_ph = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
            rag.index_models_rag([(model, all_ph)], storage_root, db_session=db)
        except Exception:
            pass
        msg = f"Restored photo to model '{model.model_no}'"

    elif t == "sample_dispatch":
        sd = snap.get("sample") or {}
        scode = str(sd.get("sample_code") or "")
        if scode and db.query(SampleDispatch.id).filter(SampleDispatch.sample_code == scode).first():
            raise HTTPException(status_code=409, detail=f"Sample '{scode}' already exists")
        model = db.query(Model).filter(func.lower(Model.model_no) == str(sd.get("model_no") or "").lower()).first() if sd.get("model_no") else None
        obj = SampleDispatch(
            sample_code=scode,
            model_id=model.id if model else None,
            model_no=sd.get("model_no") or "",
            model_image_url=sd.get("model_image_url") or "",
            factory_name=sd.get("factory_name") or "",
            sample_sent_by=sd.get("sample_sent_by") or "",
            sample_sending_date=sd.get("sample_sending_date") or "",
            sent_sample_image_path=sd.get("sent_sample_image_path") or "",
            sent_sample_image_url=sd.get("sent_sample_image_url") or "",
            sample_returning_date=sd.get("sample_returning_date") or "",
            receiving_factory_name=sd.get("receiving_factory_name") or "",
            sample_received_by=sd.get("sample_received_by") or "",
            remark_1=sd.get("remark_1") or "",
            remark_2=sd.get("remark_2") or "",
            extra_cols_json=sd.get("extra_cols_json") or "{}",
            history_json=sd.get("history_json") or "[]",
            version=int(sd.get("version") or 1),
            created_by_uid=sd.get("created_by_uid") or "",
            created_by_name=sd.get("created_by_name") or "",
            updated_by_name=actor.name,
        )
        db.add(obj)
        msg = f"Restored sample dispatch '{scode}'"

    elif t == "pricing_record":
        pd = snap.get("pricing") or {}
        pcode = str(pd.get("pricing_code") or "")
        if pcode and db.query(PricingRecord.id).filter(PricingRecord.pricing_code == pcode).first():
            raise HTTPException(status_code=409, detail=f"Pricing record '{pcode}' already exists")
        model = db.query(Model).filter(func.lower(Model.model_no) == str(pd.get("model_no") or "").lower()).first() if pd.get("model_no") else None
        obj = PricingRecord(
            pricing_code=pcode,
            model_id=model.id if model else None,
            model_no=pd.get("model_no") or "",
            product_image_url=pd.get("product_image_url") or "",
            rate=float(pd.get("rate") or 0.0),
            quantity=float(pd.get("quantity") or 1.0),
            total_amount=float(pd.get("total_amount") or 0.0),
            factory_name=pd.get("factory_name") or "",
            work_type=pd.get("work_type") or "",
            price_date=pd.get("price_date") or "",
            unit=pd.get("unit") or "Per Piece",
            custom_unit=pd.get("custom_unit") or "",
            remarks=pd.get("remarks") or "",
            extra_cols_json=pd.get("extra_cols_json") or "{}",
            history_json=pd.get("history_json") or "[]",
            version=int(pd.get("version") or 1),
            created_by_uid=pd.get("created_by_uid") or "",
            created_by_name=pd.get("created_by_name") or "",
            updated_by_name=actor.name,
        )
        db.add(obj)
        msg = f"Restored pricing record '{pcode}'"

    elif t == "order":
        od = snap.get("order") or {}
        ocode = str(od.get("order_code") or "")
        if ocode and db.query(Order.id).filter(Order.order_code == ocode).first():
            raise HTTPException(status_code=409, detail=f"Order '{ocode}' already exists")
        model = db.query(Model).filter(func.lower(Model.model_no) == str(od.get("model_no") or "").lower()).first() if od.get("model_no") else None
        obj = Order(
            order_code=ocode,
            model_id=model.id if model else None,
            model_no=od.get("model_no") or "",
            item=od.get("item") or "",
            customer=od.get("customer") or "",
            location=od.get("location") or "",
            required_qty=float(od.get("required_qty") or 0.0),
            unit=od.get("unit") or "pcs",
            factory_name=od.get("factory_name") or "",
            order_rate=float(od.get("order_rate") or 0.0),
            total_value=float(od.get("total_value") or 0.0),
            order_date=od.get("order_date") or "",
            dispatch_date=od.get("dispatch_date") or "",
            expected_completion_date=od.get("expected_completion_date") or "",
            delivery_date=od.get("delivery_date") or "",
            order_placed_by=od.get("order_placed_by") or "",
            assigned_employee=od.get("assigned_employee") or "",
            status=od.get("status") or "Order Placed",
            notes=od.get("notes") or "",
            remarks=od.get("remarks") or "",
            version=int(od.get("version") or 1),
            created_by_uid=od.get("created_by_uid") or "",
            created_by_name=od.get("created_by_name") or "",
        )
        db.add(obj)
        db.flush()
        for dd in snap.get("dispatches") or []:
            db.add(
                Dispatch(
                    dispatch_code=dd.get("dispatch_code") or "",
                    order_id=obj.id,
                    order_code=obj.order_code,
                    qty=float(dd.get("qty") or 0.0),
                    dispatch_date=dd.get("dispatch_date") or "",
                    by_name=dd.get("by_name") or "",
                    note=dd.get("note") or "",
                )
            )
        for fud in snap.get("follow_ups") or []:
            db.add(
                OrderFollowUp(
                    order_id=obj.id,
                    order_code=obj.order_code,
                    model_no=fud.get("model_no") or obj.model_no,
                    follow_up_date=fud.get("follow_up_date") or "",
                    employee_name=fud.get("employee_name") or "",
                    contact=fud.get("contact") or "",
                    details=fud.get("details") or "",
                    current_progress=fud.get("current_progress") or "",
                    pending_work=fud.get("pending_work") or "",
                    next_follow_up_date=fud.get("next_follow_up_date") or "",
                    remarks=fud.get("remarks") or "",
                    created_by_uid=fud.get("created_by_uid") or "",
                    created_by_name=fud.get("created_by_name") or "",
                )
            )
        msg = f"Restored order '{ocode}'"

    elif t == "order_follow_up":
        fud = snap.get("follow_up") or {}
        order = None
        if fud.get("order_code"):
            order = db.query(Order).filter(Order.order_code == fud["order_code"]).one_or_none()
        if order is None and fud.get("order_id"):
            order = db.query(Order).filter(Order.id == int(fud["order_id"])).one_or_none()
        if order is None:
            raise HTTPException(status_code=404, detail="Parent order no longer exists. Restore the order first.")
        db.add(
            OrderFollowUp(
                order_id=order.id,
                order_code=order.order_code,
                model_no=fud.get("model_no") or order.model_no,
                follow_up_date=fud.get("follow_up_date") or "",
                employee_name=fud.get("employee_name") or "",
                contact=fud.get("contact") or "",
                details=fud.get("details") or "",
                current_progress=fud.get("current_progress") or "",
                pending_work=fud.get("pending_work") or "",
                next_follow_up_date=fud.get("next_follow_up_date") or "",
                remarks=fud.get("remarks") or "",
                created_by_uid=fud.get("created_by_uid") or "",
                created_by_name=fud.get("created_by_name") or "",
            )
        )
        msg = f"Restored follow-up entry to {order.order_code}"

    elif t == "costing":
        cd = snap.get("costing") or {}
        ccode = str(cd.get("costing_code") or "")
        if ccode and db.query(CostingRecord.id).filter(CostingRecord.costing_code == ccode).first():
            raise HTTPException(status_code=409, detail=f"Costing '{ccode}' already exists")
        model = db.query(Model).filter(func.lower(Model.model_no) == str(cd.get("model_no") or "").lower()).first() if cd.get("model_no") else None
        obj = CostingRecord(
            costing_code=ccode,
            model_id=model.id if model else None,
            model_no=cd.get("model_no") or "",
            order_id=cd.get("order_id"),
            order_code=cd.get("order_code") or "",
            title=cd.get("title") or "",
            status=cd.get("status") or "Estimated",
            method=cd.get("method") or "per_hour",
            quantity=float(cd.get("quantity") or 1.0),
            rate_per_piece=float(cd.get("rate_per_piece") or 0.0),
            hours=float(cd.get("hours") or 0.0),
            minutes=float(cd.get("minutes") or 0.0),
            hourly_rate=float(cd.get("hourly_rate") or 0.0),
            per_minute_rate=float(cd.get("per_minute_rate") or 0.0),
            labour_hours=float(cd.get("labour_hours") or 0.0),
            labour_minutes=float(cd.get("labour_minutes") or 0.0),
            labour_hourly_rate=float(cd.get("labour_hourly_rate") or 0.0),
            labour_cost=float(cd.get("labour_cost") or 0.0),
            material_cost=float(cd.get("material_cost") or 0.0),
            additional_labour_cost=float(cd.get("additional_labour_cost") or 0.0),
            additional_charges=float(cd.get("additional_charges") or 0.0),
            operational_cost=float(cd.get("operational_cost") or 0.0),
            custom_charges_json=cd.get("custom_charges_json") or "[]",
            work_items_json=cd.get("work_items_json") or "[]",
            adjustment_amount=float(cd.get("adjustment_amount") or 0.0),
            subtotal_cost=float(cd.get("subtotal_cost") or 0.0),
            total_cost=float(cd.get("total_cost") or 0.0),
            cost_per_piece=float(cd.get("cost_per_piece") or 0.0),
            notes=cd.get("notes") or "",
            costing_by=cd.get("costing_by") or "",
            version=int(cd.get("version") or 1),
            created_by_uid=cd.get("created_by_uid") or "",
            created_by_name=cd.get("created_by_name") or "",
            updated_by_name=actor.name,
        )
        db.add(obj)
        db.flush()
        for wi in snap.get("work_items") or []:
            db.add(
                CostingWorkItem(
                    costing_id=obj.id,
                    model_id=model.id if model else None,
                    model_no=wi.get("model_no") or obj.model_no,
                    order_id=obj.order_id,
                    work_category_id=wi.get("work_category_id"),
                    main_category=wi.get("main_category") or "",
                    subcategory=wi.get("subcategory") or "",
                    work_type=wi.get("work_type") or "",
                    method=wi.get("method") or "per_hour",
                    hours=float(wi.get("hours") or 0.0),
                    minutes=float(wi.get("minutes") or 0.0),
                    hourly_rate=float(wi.get("hourly_rate") or 0.0),
                    per_minute_rate=float(wi.get("per_minute_rate") or 0.0),
                    quantity=float(wi.get("quantity") or 1.0),
                    rate_per_piece=float(wi.get("rate_per_piece") or 0.0),
                    labour_cost=float(wi.get("labour_cost") or 0.0),
                    material_cost=float(wi.get("material_cost") or 0.0),
                    additional_charges=float(wi.get("additional_charges") or 0.0),
                    total_cost=float(wi.get("total_cost") or 0.0),
                    notes=wi.get("notes") or "",
                    sort_order=int(wi.get("sort_order") or 0),
                )
            )
        msg = f"Restored costing '{ccode}'"

    elif t == "costing_paper":
        cp = snap.get("paper") or {}
        model = db.query(Model).filter(func.lower(Model.model_no) == str(cp.get("model_no") or "").lower()).first() if cp.get("model_no") else None
        if model is None:
            raise HTTPException(status_code=404, detail="Parent model no longer exists. Restore the model first.")
        pcode = str(cp.get("paper_code") or "")
        if pcode and db.query(CostingPaper.id).filter(CostingPaper.paper_code == pcode).first():
            raise HTTPException(status_code=409, detail=f"Costing paper '{pcode}' already exists")
        db.add(
            CostingPaper(
                paper_code=pcode,
                model_id=model.id,
                model_no=model.model_no,
                title=cp.get("title") or "Costing Paper",
                notes=cp.get("notes") or "",
                pages_json=cp.get("pages_json") or "[]",
                version=int(cp.get("version") or 1),
                version_history_json=cp.get("version_history_json") or "[]",
                uploaded_by_uid=cp.get("uploaded_by_uid") or "",
                uploaded_by_name=cp.get("uploaded_by_name") or "",
            )
        )
        msg = f"Restored costing paper '{pcode}'"

    elif t == "excel_record":
        rec = snap.get("record") or {}
        db.add(
            ExcelRecord(
                batch_id=rec.get("batch_id") or "",
                source_file=rec.get("source_file") or "workbook.xlsx",
                sheet=rec.get("sheet") or "Sheet1",
                excel_row=int(rec.get("excel_row") or 1),
                model_no=rec.get("model_no") or "",
                design_name=rec.get("design_name") or "",
                category=rec.get("category") or "",
                maker=rec.get("maker") or "",
                material=rec.get("material") or "",
                customer=rec.get("customer") or "",
                qty=rec.get("qty") or "",
                status=rec.get("status") or "",
                order_date=rec.get("order_date") or "",
                dispatch_date=rec.get("dispatch_date") or "",
                dates_json=rec.get("dates_json") or "{}",
                remarks=rec.get("remarks") or "",
                payload_json=rec.get("payload_json") or "{}",
            )
        )
        msg = f"Restored Excel record '{item.item_name}'"

    elif t == "excel_batch":
        recs = snap.get("records") or []
        for rec in recs:
            db.add(
                ExcelRecord(
                    batch_id=rec.get("batch_id") or "",
                    source_file=rec.get("source_file") or "workbook.xlsx",
                    sheet=rec.get("sheet") or "Sheet1",
                    excel_row=int(rec.get("excel_row") or 1),
                    model_no=rec.get("model_no") or "",
                    design_name=rec.get("design_name") or "",
                    category=rec.get("category") or "",
                    maker=rec.get("maker") or "",
                    material=rec.get("material") or "",
                    customer=rec.get("customer") or "",
                    qty=rec.get("qty") or "",
                    status=rec.get("status") or "",
                    order_date=rec.get("order_date") or "",
                    dispatch_date=rec.get("dispatch_date") or "",
                    dates_json=rec.get("dates_json") or "{}",
                    remarks=rec.get("remarks") or "",
                    payload_json=rec.get("payload_json") or "{}",
                )
            )
        msg = f"Restored Excel batch '{item.item_name}' ({len(recs)} row(s))"

    elif t == "custom_column":
        module_key = str(snap.get("module_key") or "")
        col_def = snap.get("column") or {}
        values_by_id = snap.get("values_by_id") or {}
        cfg = db.query(CustomFieldConfig).filter(CustomFieldConfig.module_key == module_key).one_or_none()
        cols = _parse_json_list(cfg.columns_json) if cfg else []
        col_key = str(col_def.get("key") or "")
        if not any(str(c.get("key")) == col_key for c in cols if isinstance(c, dict)):
            cols.append(col_def)
        if cfg is None:
            db.add(CustomFieldConfig(module_key=module_key, columns_json=json.dumps(cols, ensure_ascii=False)))
        else:
            cfg.columns_json = json.dumps(cols, ensure_ascii=False)
            cfg.updated_at = _utcnow()
        target_cls = SampleDispatch if module_key == "sample_dispatches" else PricingRecord
        for rid_str, val in values_by_id.items():
            if not str(rid_str).isdigit():
                continue
            r = db.query(target_cls).filter(target_cls.id == int(rid_str)).one_or_none()
            if r is None:
                continue
            extras = _parse_json_dict(r.extra_cols_json)
            extras[col_key] = val
            r.extra_cols_json = json.dumps(extras, ensure_ascii=False)
        msg = f"Restored custom column '{col_def.get('label', col_key)}'"

    else:
        raise HTTPException(status_code=400, detail=f"Unsupported recycle bin item type: {t}")

    item.status = "restored"
    item.restored_by_uid = actor.uid
    item.restored_by_name = actor.name
    item.restored_at = _utcnow()
    return msg


@router.get("/recycle-bin")
def list_recycle_bin(
    q: str | None = Query(None),
    section: str | None = Query(None),
    item_type: str | None = Query(None),
    year: int | None = Query(None),
    month: int | None = Query(None),
    status: str = Query("deleted"),  # deleted | restored | purged | all
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    _user: User = Depends(require_perm("recycle_bin:read")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    purge_expired_recycle_bin(db, _storage_root())
    query = db.query(RecycleBinItem)
    if status in {"deleted", "restored", "purged"}:
        query = query.filter(RecycleBinItem.status == status)
    if section:
        query = query.filter(RecycleBinItem.section == section.strip())
    if item_type:
        query = query.filter(RecycleBinItem.item_type == item_type.strip())
    if year:
        query = query.filter(RecycleBinItem.original_year == year)
    if month:
        query = query.filter(RecycleBinItem.original_month == month)
    if q:
        pat = f"%{q.strip()}%"
        query = query.filter(
            or_(
                RecycleBinItem.item_name.ilike(pat),
                RecycleBinItem.section.ilike(pat),
                RecycleBinItem.original_location.ilike(pat),
                RecycleBinItem.deleted_by_name.ilike(pat),
                RecycleBinItem.restored_by_name.ilike(pat),
            )
        )
    total = query.count()
    items = (
        query.order_by(RecycleBinItem.deleted_at.desc(), RecycleBinItem.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    now = _utcnow()
    soon = now + timedelta(days=7)
    active_deleted = int(db.query(func.count(RecycleBinItem.id)).filter(RecycleBinItem.status == "deleted").scalar() or 0)
    expiring_soon = int(
        db.query(func.count(RecycleBinItem.id))
        .filter(RecycleBinItem.status == "deleted", RecycleBinItem.expires_at <= soon)
        .scalar()
        or 0
    )
    restored_count = int(db.query(func.count(RecycleBinItem.id)).filter(RecycleBinItem.status == "restored").scalar() or 0)
    purged_count = int(db.query(func.count(RecycleBinItem.id)).filter(RecycleBinItem.status == "purged").scalar() or 0)
    sections = sorted({r[0] for r in db.query(func.distinct(RecycleBinItem.section)).all() if r[0]})
    years = sorted({int(r[0]) for r in db.query(func.distinct(RecycleBinItem.original_year)).all() if r[0]}, reverse=True)
    return {
        "items": [_bin_item_dict(i) for i in items],
        "total": total,
        "limit": limit,
        "offset": offset,
        "retention_days": RETENTION_DAYS,
        "stats": {
            "deleted_count": active_deleted,
            "expiring_soon": expiring_soon,
            "restored_count": restored_count,
            "purged_count": purged_count,
        },
        "facets": {
            "sections": sections,
            "years": years,
        },
    }


@router.post("/recycle-bin/{item_id}/restore")
def restore_recycle_bin_item(
    item_id: int,
    request: Request,
    actor: User = Depends(require_perm("recycle_bin:restore")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    item = db.query(RecycleBinItem).filter(RecycleBinItem.id == item_id).one_or_none()
    if item is None:
        raise HTTPException(status_code=404, detail="Recycle bin item not found")
    msg = _restore_bin_item(db, item, actor, _storage_root())
    write_audit_log(db, actor, "Recycle Bin restored", f"{item.section} · {item.item_name}", request.client.host if request.client else "")
    db.commit()
    return {"restored": item.id, "message": msg, "item": _bin_item_dict(item)}


@router.post("/recycle-bin/restore-all")
def restore_all_recycle_bin(
    request: Request,
    payload: dict[str, Any] | None = Body(default=None),
    actor: User = Depends(require_perm("recycle_bin:restore")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    body = payload or {}
    raw_ids = body.get("ids")
    query = db.query(RecycleBinItem).filter(RecycleBinItem.status == "deleted")
    if isinstance(raw_ids, list) and raw_ids:
        ids = [int(x) for x in raw_ids if str(x).isdigit()]
        if ids:
            query = query.filter(RecycleBinItem.id.in_(ids))
    # Restore parent sheets/models/orders first so children attach cleanly
    priority = {
        "monthly_sheet": 1,
        "model": 1,
        "order": 1,
        "monthly_row": 2,
        "monthly_column": 2,
        "custom_column": 2,
        "model_photo": 3,
        "costing_paper": 3,
        "order_follow_up": 3,
        "sent_entry": 3,
        "sample_dispatch": 3,
        "pricing_record": 3,
        "costing": 3,
        "excel_batch": 3,
        "excel_record": 3,
        "remark_note": 4,
    }
    items = sorted(query.all(), key=lambda x: (priority.get(x.item_type, 5), x.id))
    restored = 0
    errors: list[dict[str, Any]] = []
    sroot = _storage_root()
    for it in items:
        try:
            _restore_bin_item(db, it, actor, sroot)
            restored += 1
        except HTTPException as exc:
            errors.append({"id": it.id, "name": it.item_name, "error": exc.detail})
        except Exception as exc:
            errors.append({"id": it.id, "name": it.item_name, "error": str(exc)})
    write_audit_log(db, actor, "Recycle Bin restore all", f"Restored {restored} item(s), {len(errors)} error(s)", request.client.host if request.client else "")
    db.commit()
    return {"restored_count": restored, "errors": errors}


@router.delete("/recycle-bin/empty")
def empty_recycle_bin(
    request: Request,
    confirm: bool = Query(False),
    actor: User = Depends(require_perm("recycle_bin:delete_permanent")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not confirm:
        raise HTTPException(status_code=400, detail="Confirmation required (confirm=true) to permanently delete all Recycle Bin items")
    items = db.query(RecycleBinItem).filter(RecycleBinItem.status == "deleted").all()
    sroot = _storage_root()
    for item in items:
        _hard_delete_bin_item(db, item, actor.name, actor.uid, sroot)
    write_audit_log(db, actor, "Recycle Bin emptied", f"Permanently deleted {len(items)} item(s)", request.client.host if request.client else "")
    db.commit()
    return {"purged_count": len(items)}


@router.post("/recycle-bin/bulk-delete-permanent")
def bulk_delete_permanent_recycle_bin(
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("recycle_bin:delete_permanent")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    raw_ids = payload.get("ids") or []
    ids = [int(x) for x in raw_ids if str(x).isdigit()]
    if not ids:
        raise HTTPException(status_code=422, detail="Select at least one item to permanently delete")
    items = db.query(RecycleBinItem).filter(RecycleBinItem.id.in_(ids), RecycleBinItem.status == "deleted").all()
    sroot = _storage_root()
    for item in items:
        _hard_delete_bin_item(db, item, actor.name, actor.uid, sroot)
    write_audit_log(db, actor, "Recycle Bin permanent delete", f"Permanently deleted {len(items)} selected item(s)", request.client.host if request.client else "")
    db.commit()
    return {"purged_count": len(items)}


@router.delete("/recycle-bin/{item_id}")
def delete_permanent_recycle_bin_item(
    item_id: int,
    request: Request,
    actor: User = Depends(require_perm("recycle_bin:delete_permanent")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    item = db.query(RecycleBinItem).filter(RecycleBinItem.id == item_id).one_or_none()
    if item is None:
        raise HTTPException(status_code=404, detail="Recycle bin item not found")
    if item.status != "deleted":
        raise HTTPException(status_code=409, detail=f"Cannot permanently delete an item with status '{item.status}'")
    _hard_delete_bin_item(db, item, actor.name, actor.uid, _storage_root())
    write_audit_log(db, actor, "Recycle Bin permanent delete", f"{item.section} · {item.item_name}", request.client.host if request.client else "")
    db.commit()
    return {"purged": item.id}


@router.post("/recycle-bin/purge-expired")
def trigger_purge_expired(
    _actor: User = Depends(require_perm("recycle_bin:read")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    count = purge_expired_recycle_bin(db, _storage_root(), force=True)
    return {"purged_count": count}
