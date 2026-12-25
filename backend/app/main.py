from __future__ import annotations

import hashlib
import io
import json
import os
import re
import secrets
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Body, Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from PIL import Image, UnidentifiedImageError
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session

try:
    import qrcode
except Exception:  # QR dependency is optional for API-only deployments.
    qrcode = None  # type: ignore[assignment]

from . import ai, rag
from .auth import configure_auth, get_current_user, require_perm, router as auth_router, write_audit_log
from .db import (
    IS_POSTGRES,
    VECTOR_DIM,
    AuditLog,
    CostingPaper,
    CostingRecord,
    CostingWorkItem,
    ExcelRecord,
    MaterialAllocation,
    MaterialMovement,
    Model,
    ModelMaterialRequirement,
    ModelWorkCategory,
    MonthlyOrderRow,
    Order,
    OrderFollowUp,
    Photo,
    PricingRecord,
    SampleDispatch,
    User,
    Vector,
    get_db,
    init_db,
)
from .erp_routes import configure_erp_routes, router as erp_router
from .final_routes import configure_final_routes, router as final_router
from .recycle_bin import configure_recycle_bin, move_to_recycle_bin, purge_expired_recycle_bin, router as recycle_bin_router
from .remarks_routes import entity_ids_matching_remark, get_remarks_map, record_remark_note, router as remarks_router
from .excel_export import build_workbook_bytes, format_remarks_history_lines
from .excel_catalogue import parse_catalogue_xlsx
from .security import sanitize_excel_cell
from .storage import (
    delete_photo_assets,
    open_stored_image,
    prepare_image_bytes,
    save_photo_assets,
    storage_info,
    storage_url,
)

_RAW_STORAGE = os.getenv("STORAGE_DIR", "storage")
STORAGE_ROOT = Path(_RAW_STORAGE).expanduser()
if not STORAGE_ROOT.is_absolute():
    STORAGE_ROOT = (Path(__file__).resolve().parents[1] / STORAGE_ROOT).resolve()

APP_URL = os.getenv("APP_URL", "http://127.0.0.1:5173").rstrip("/")
EMBED_ON_UPLOAD = os.getenv("EMBED_ON_UPLOAD", "true").lower() not in {"0", "false", "no", "off"}
MAX_IMAGE_BYTES = int(os.getenv("MAX_IMAGE_BYTES", str(15 * 1024 * 1024)))
MAX_EXCEL_BYTES = int(os.getenv("MAX_EXCEL_BYTES", str(30 * 1024 * 1024)))
MODEL_NO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
QR_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")

STORAGE_ROOT.mkdir(parents=True, exist_ok=True)
(STORAGE_ROOT / "photos").mkdir(parents=True, exist_ok=True)
configure_auth(STORAGE_ROOT)
configure_erp_routes(STORAGE_ROOT)
configure_final_routes(STORAGE_ROOT)
configure_recycle_bin(STORAGE_ROOT)

_raw_origins = os.getenv("CORS_ORIGINS", "")
CORS_ORIGINS = [
    o.strip().rstrip("/")
    for o in (_raw_origins.split(",") if _raw_origins.strip() else [APP_URL, "http://127.0.0.1:5173", "http://localhost:5173"])
    if o.strip() and o.strip() != "*"
]
CORS_ORIGINS = list(dict.fromkeys(CORS_ORIGINS))

api_security = [Depends(get_current_user)]


def _read_limited_bytes(raw: bytes, limit: int, label: str) -> bytes:
    if len(raw) > limit:
        raise HTTPException(
            status_code=413,
            detail=f"{label} exceeds maximum size of {limit // (1024 * 1024)} MB",
        )
    return raw


@asynccontextmanager
async def lifespan(_app: FastAPI):
    STORAGE_ROOT.mkdir(parents=True, exist_ok=True)
    (STORAGE_ROOT / "photos").mkdir(parents=True, exist_ok=True)
    init_db()
    try:
        from .db import SessionLocal

        _pdb = SessionLocal()
        try:
            purge_expired_recycle_bin(_pdb, STORAGE_ROOT, force=True)
        finally:
            _pdb.close()
    except Exception:
        pass
    if os.getenv("WARMUP_AI_ON_BOOT", "true").lower() not in {"0", "false", "no", "off"}:
        threading.Thread(target=rag.warmup_models, args=(STORAGE_ROOT,), daemon=True).start()
    else:
        threading.Thread(target=rag.warmup_caches, args=(STORAGE_ROOT,), daemon=True).start()
    yield


app = FastAPI(
    title="Yindu Arts Ygr ERP API",
    version="1.0.0",
    lifespan=lifespan,
    description="Model catalogue, QR lookup, DINOv2 image similarity, and Excel records for Yindu Arts Ygr.",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Requested-With"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(self), microphone=(), geolocation=()")
    if request.url.path.startswith("/api/auth"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Pragma"] = "no-cache"
    return response


app.include_router(auth_router)
app.include_router(erp_router)
app.include_router(final_router)
app.include_router(recycle_bin_router)
app.include_router(remarks_router)


@app.get("/storage/{file_path:path}")
def serve_protected_storage(
    file_path: str,
    _user: User = Depends(get_current_user),
) -> FileResponse:
    photos_root = (STORAGE_ROOT / "photos").resolve()
    target = (STORAGE_ROOT / file_path).resolve()
    if not target.is_relative_to(photos_root) or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(target, headers={"Cache-Control": "private, max-age=3600"})


def qr_payload(model: Model) -> str:
    return f"YINDUARTS|{model.qr_id}|{model.model_no}|{APP_URL}/#/model/{model.model_no}"


def _json_len(value: str) -> int:
    if not value:
        return 0
    try:
        parsed = json.loads(value)
        return len(parsed) if isinstance(parsed, list) else 0
    except Exception:
        return 0


def photo_dict(photo: Photo, model: Model | None = None) -> dict[str, Any]:
    result = {
        "id": photo.id,
        "model_id": photo.model_id,
        "sort_order": int(getattr(photo, "sort_order", 0) or 0),
        "storage_path": photo.storage_path,
        "url": storage_url(photo.storage_path),
        "thumb_path": photo.thumb_path or "",
        "thumb_url": storage_url(photo.thumb_path) if photo.thumb_path else "",
        "embedded": bool(photo.embedding_json),
        "embedding_dim": _json_len(photo.embedding_json or ""),
        "embedding_engine": photo.embedding_engine or "",
        "created_at": photo.created_at.isoformat() if photo.created_at else None,
    }
    if model is not None:
        result["model_no"] = model.model_no
        result["model_name"] = model.name
        result["category"] = model.category or ""
        result["maker"] = model.maker or ""
        result["material"] = model.material or ""
        result["cost"] = model.cost or 0
    return result


def model_dict(model: Model, photos: list[Photo] | None = None) -> dict[str, Any]:
    ai_meta: dict[str, Any] = {}
    if getattr(model, "ai_metadata_json", ""):
        try:
            ai_meta = json.loads(model.ai_metadata_json or "{}")
        except Exception:
            ai_meta = {}
    created_iso = model.created_at.isoformat() if model.created_at else None
    updated_dt = getattr(model, "updated_at", None) or model.created_at
    updated_iso = updated_dt.isoformat() if updated_dt else created_iso
    m_date = (getattr(model, "model_date", "") or "").strip()
    if not m_date and model.created_at:
        m_date = model.created_at.date().isoformat()
    return {
        "id": model.id,
        "model_no": model.model_no,
        "name": model.name,
        "category": model.category or "",
        "maker": model.maker or "",
        "material": model.material or "",
        "cost": model.cost or 0,
        "description": model.description or "",
        "remarks": getattr(model, "remarks", "") or "",
        "ai_metadata": ai_meta,
        "qr_id": model.qr_id,
        "qr_payload": qr_payload(model),
        "model_date": m_date,
        "version": int(getattr(model, "version", 1) or 1),
        "created_at": created_iso,
        "updated_at": updated_iso,
        "photos": [photo_dict(photo, model) for photo in (photos or [])],
    }


def get_model_or_404(db: Session, model_no: str) -> Model:
    cleaned = (model_no or "").strip()
    model = db.query(Model).filter(Model.model_no == cleaned).one_or_none()
    if model is None and cleaned:
        model = db.query(Model).filter(func.lower(Model.model_no) == cleaned.lower()).first()
    if model is None:
        raise HTTPException(status_code=404, detail="Model not found")
    return model


def photos_for_models(db: Session, models: list[Model]) -> dict[int, list[Photo]]:
    if not models:
        return {}
    grouped: dict[int, list[Photo]] = {model.id: [] for model in models}
    rows = (
        db.query(Photo)
        .filter(Photo.model_id.in_([model.id for model in models]))
        .order_by(Photo.sort_order.asc(), Photo.id.asc())
        .all()
    )
    for row in rows:
        grouped.setdefault(row.model_id, []).append(row)
    return grouped


def delete_photo_files(photo: Photo) -> None:
    delete_photo_assets(
        photo.storage_path or "",
        photo.thumb_path or "",
        getattr(photo, "cloudinary_public_id", "") or "",
        STORAGE_ROOT,
    )


def _apply_embedding(photo: Photo, image: Image.Image, precomputed_vector: list[float] | None = None) -> dict[str, Any]:
    if precomputed_vector and len(precomputed_vector) == VECTOR_DIM:
        vector = [round(float(x), 6) for x in precomputed_vector]
        result = {"vector": vector, "engine": f"dinov2:client-browser", "dim": len(vector)}
    else:
        result = ai.embed_image(image.convert("RGB"))
        vector = result["vector"]
    photo.embedding_json = json.dumps(vector)
    photo.embedding_engine = result["engine"]
    if IS_POSTGRES and Vector is not None and hasattr(photo, "embedding") and len(vector) == VECTOR_DIM:
        photo.embedding = vector
    return result


def embed_photo(photo: Photo) -> dict[str, Any]:
    with open_stored_image(photo.storage_path, STORAGE_ROOT) as image:
        return _apply_embedding(photo, image)


def save_photo_bytes(
    db: Session,
    model: Model,
    data: bytes,
    filename_hint: str = "photo",
    precomputed_vector: list[float] | None = None,
    sort_order: int = 0,
    embed_now: bool | None = None,
) -> Photo:
    try:
        ext, thumb_bytes, digest = prepare_image_bytes(data)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"{exc}: {filename_hint}") from exc

    storage_path, thumb_path, public_id = save_photo_assets(
        model.model_no, data, ext, thumb_bytes, STORAGE_ROOT, model_name=model.name or ""
    )
    photo = Photo(
        model_id=model.id,
        sort_order=int(sort_order),
        storage_path=storage_path,
        thumb_path=thumb_path,
        cloudinary_public_id=public_id,
        image_sha256=digest,
    )
    should_embed = EMBED_ON_UPLOAD if embed_now is None else bool(embed_now)
    try:
        db.add(photo)
        db.flush()
        if should_embed:
            with Image.open(io.BytesIO(data)) as image:
                image.load()
                _apply_embedding(photo, image, precomputed_vector=precomputed_vector)
        return photo
    except Exception:
        delete_photo_files(photo)
        raise


async def save_photo(
    db: Session,
    model: Model,
    upload: UploadFile,
    precomputed_vector: list[float] | None = None,
    sort_order: int = 0,
    embed_now: bool | None = None,
) -> Photo:
    data = _read_limited_bytes(await upload.read(), MAX_IMAGE_BYTES, upload.filename or "Photo")
    if not data:
        raise HTTPException(status_code=400, detail=f"Empty upload: {upload.filename or 'photo'}")
    return save_photo_bytes(
        db,
        model,
        data,
        upload.filename or "photo",
        precomputed_vector=precomputed_vector,
        sort_order=sort_order,
        embed_now=embed_now,
    )


def generate_qr_id(db: Session, supplied: str | None) -> str:
    if supplied:
        qr_id = supplied.strip()
        if not QR_ID_RE.match(qr_id):
            raise HTTPException(status_code=422, detail="Invalid qr_id")
        if db.query(Model.id).filter(Model.qr_id == qr_id).first():
            raise HTTPException(status_code=409, detail="QR ID already exists")
        return qr_id
    while True:
        qr_id = "YNQR-" + uuid.uuid4().hex[:12].upper()
        if not db.query(Model.id).filter(Model.qr_id == qr_id).first():
            return qr_id


@app.get("/")
def root() -> dict[str, Any]:
    return {
        "service": "Yindu Arts Ygr ERP API",
        "version": "1.0.0",
        "docs": "/docs",
        "health": "/health",
        "database": "postgresql+pgvector" if IS_POSTGRES else "sqlite",
        "ai": ai.engine_info(),
    }


@app.api_route("/health", methods=["GET", "HEAD"])
def health_liveness() -> dict[str, Any]:
    """Fast liveness probe for Render / container health checks (<5ms, zero DB blocking)."""
    return {
        "status": "ok",
        "database": "postgresql+pgvector" if IS_POSTGRES else "sqlite",
        "storage": storage_info(STORAGE_ROOT),
        "ai": ai.engine_info(),
    }


@app.api_route("/api/health", methods=["GET", "HEAD"])
def health() -> dict[str, Any]:
    try:
        rag_info = rag.rag_status(STORAGE_ROOT)
    except Exception as exc:
        rag_info = {"error": str(exc)}
    return {
        "status": "ok",
        "database": "postgresql+pgvector" if IS_POSTGRES else "sqlite",
        "storage": storage_info(STORAGE_ROOT),
        "ai": ai.engine_info(),
        "rag": rag_info,
    }


def _parse_client_dinov2_list(raw_json: str) -> list[list[float]]:
    if not raw_json or not raw_json.strip():
        return []
    try:
        parsed = json.loads(raw_json)
        if not isinstance(parsed, list):
            return []
        out: list[list[float]] = []
        for row in parsed:
            if isinstance(row, list) and len(row) == VECTOR_DIM:
                out.append([float(x) for x in row])
            else:
                out.append([])
        return out
    except Exception:
        return []


@app.post("/api/models", status_code=201)
async def create_model(
    request: Request,
    model_no: str = Form(...),
    name: str = Form(...),
    category: str = Form(""),
    maker: str = Form(""),
    material: str = Form(""),
    cost: float = Form(0),
    description: str = Form(""),
    remarks: str = Form(""),
    model_date: str = Form(""),
    ai_metadata_json: str = Form(""),
    qr_id: str | None = Form(None),
    dinov2_vecs_json: str = Form(""),
    background_embed: bool = Form(False),
    photos: list[UploadFile] = File(default=[]),
    actor: User = Depends(require_perm("catalogue:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model_no = model_no.strip()
    if not MODEL_NO_RE.match(model_no):
        raise HTTPException(status_code=422, detail="Invalid model_no")
    if db.query(Model.id).filter(Model.model_no == model_no).first():
        raise HTTPException(status_code=409, detail="Model number already exists")

    client_vecs = _parse_client_dinov2_list(dinov2_vecs_json) if not ai.server_vision_available() else []
    qr_value = generate_qr_id(db, qr_id)
    cleaned_date = normalize_date(model_date) or model_date.strip() or date.today().isoformat()
    model = Model(
        model_no=model_no,
        name=name.strip(),
        category=category.strip(),
        maker=maker.strip(),
        material=material.strip(),
        cost=cost,
        description=description.strip(),
        remarks=remarks.strip(),
        ai_metadata_json=ai_metadata_json.strip(),
        qr_id=qr_value,
        model_date=cleaned_date,
    )
    saved: list[Photo] = []
    client_items: list[tuple[Model, Photo, list[float]]] = []
    try:
        db.add(model)
        db.flush()
        photo_idx = 0
        for upload in photos or []:
            if not (upload.filename or "").strip():
                continue
            cvec = client_vecs[photo_idx] if photo_idx < len(client_vecs) and client_vecs[photo_idx] else None
            # When background_embed=True and no client vectors, defer embedding to background job for fast bulk response.
            embed_now = False if (background_embed and cvec is None) else None
            ph = await save_photo(db, model, upload, precomputed_vector=cvec, sort_order=photo_idx, embed_now=embed_now)
            saved.append(ph)
            if cvec:
                client_items.append((model, ph, cvec))
            photo_idx += 1
        if remarks.strip():
            record_remark_note(db, "model", model.model_no, remarks.strip(), actor, remark_type="general", entity_label=model.model_no)
        write_audit_log(
            db,
            actor,
            "Model created",
            f"{model.model_no} · {model.name} ({len(saved)} photo(s))",
            request.client.host if request.client else "",
        )
        db.commit()
        db.refresh(model)
        invalidate_photo_matrix_cache()
    except HTTPException:
        db.rollback()
        for photo in saved:
            delete_photo_files(photo)
        raise
    except Exception as exc:
        db.rollback()
        for photo in saved:
            delete_photo_files(photo)
        raise HTTPException(status_code=500, detail=f"Could not create model: {exc}") from exc

    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    if EMBED_ON_UPLOAD:
        try:
            if client_items:
                rag.upsert_dinov2_vectors(client_items, STORAGE_ROOT, db_session=db)
            if background_embed and rows:
                rag.upsert_parent_docs([(model, rows)])
                rag.enqueue_model_index([model.id], STORAGE_ROOT)
            else:
                rag.index_models_rag([(model, rows)], STORAGE_ROOT, db_session=db)
        except Exception as exc:
            import sys
            print(f"[rag] index on create_model({model.model_no}) warning: {exc}", file=sys.stderr)
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model), "background_embedding": bool(background_embed and EMBED_ON_UPLOAD)}


def _filter_models_query(
    db: Session,
    q: str | None,
    category: str | None,
    maker: str | None,
    date_field: str = "model_date",
    from_date: str | None = None,
    to_date: str | None = None,
    month: int | None = None,
    year: int | None = None,
):
    query = db.query(Model)
    if q:
        pattern = f"%{q.strip()}%"
        remark_model_nos = list(entity_ids_matching_remark(db, "model", q))
        conds = [
            Model.model_no.ilike(pattern),
            Model.name.ilike(pattern),
            Model.category.ilike(pattern),
            Model.maker.ilike(pattern),
            Model.material.ilike(pattern),
            Model.description.ilike(pattern),
            Model.remarks.ilike(pattern),
            Model.qr_id.ilike(pattern),
        ]
        if remark_model_nos:
            conds.append(Model.model_no.in_(remark_model_nos))
        query = query.filter(or_(*conds))
    if category:
        query = query.filter(Model.category.ilike(f"%{category.strip()}%"))
    if maker:
        query = query.filter(Model.maker.ilike(f"%{maker.strip()}%"))

    eff_from = (from_date or "").strip() or None
    eff_to = (to_date or "").strip() or None
    if year and month and 1 <= month <= 12 and not (eff_from or eff_to):
        import calendar

        last_day = calendar.monthrange(year, month)[1]
        eff_from = f"{year:04d}-{month:02d}-01"
        eff_to = f"{year:04d}-{month:02d}-{last_day:02d}"
    elif year and not month and not (eff_from or eff_to):
        eff_from = f"{year:04d}-01-01"
        eff_to = f"{year:04d}-12-31"

    if eff_from or eff_to:
        df = (date_field or "model_date").strip()
        if df == "created_at":
            if eff_from:
                try:
                    query = query.filter(Model.created_at >= datetime.fromisoformat(eff_from))
                except ValueError:
                    pass
            if eff_to:
                try:
                    query = query.filter(Model.created_at <= datetime.fromisoformat(eff_to + "T23:59:59"))
                except ValueError:
                    pass
        elif df == "updated_at":
            if eff_from:
                try:
                    query = query.filter(Model.updated_at >= datetime.fromisoformat(eff_from))
                except ValueError:
                    pass
            if eff_to:
                try:
                    query = query.filter(Model.updated_at <= datetime.fromisoformat(eff_to + "T23:59:59"))
                except ValueError:
                    pass
        elif df in {"order_date", "dispatch_date", "delivery_date"}:
            # Find matching model numbers across Orders, MonthlyOrderRows, and ExcelRecords
            matching_nos: set[str] = set()
            ord_col = getattr(Order, df)
            oq = db.query(Order.model_no).filter(Order.model_no != "")
            if eff_from:
                oq = oq.filter(ord_col >= eff_from)
            if eff_to:
                oq = oq.filter(ord_col <= eff_to)
            matching_nos.update(r[0].lower() for r in oq.all() if r[0])

            m_col = MonthlyOrderRow.material_dispatch_date if df == "dispatch_date" else getattr(MonthlyOrderRow, df)
            mq = db.query(MonthlyOrderRow.model_no).filter(MonthlyOrderRow.model_no != "")
            if eff_from:
                mq = mq.filter(m_col >= eff_from)
            if eff_to:
                mq = mq.filter(m_col <= eff_to)
            matching_nos.update(r[0].lower() for r in mq.all() if r[0])

            if df in {"order_date", "dispatch_date"}:
                ex_col = ExcelRecord.order_date if df == "order_date" else ExcelRecord.dispatch_date
                eq = db.query(ExcelRecord.model_no).filter(ExcelRecord.model_no != "")
                if eff_from:
                    eq = eq.filter(ex_col >= eff_from)
                if eff_to:
                    eq = eq.filter(ex_col <= eff_to)
                matching_nos.update(r[0].lower() for r in eq.all() if r[0])

            if matching_nos:
                query = query.filter(func.lower(Model.model_no).in_(list(matching_nos)))
            else:
                query = query.filter(Model.id == -1)
        else:
            if eff_from:
                try:
                    dt_f = datetime.fromisoformat(eff_from)
                    query = query.filter(or_(Model.model_date >= eff_from, (Model.model_date == "") & (Model.created_at >= dt_f)))
                except ValueError:
                    query = query.filter(Model.model_date >= eff_from)
            if eff_to:
                try:
                    dt_t = datetime.fromisoformat(eff_to + "T23:59:59")
                    query = query.filter(or_((Model.model_date != "") & (Model.model_date <= eff_to), (Model.model_date == "") & (Model.created_at <= dt_t)))
                except ValueError:
                    query = query.filter(Model.model_date <= eff_to)

    return query


@app.get("/api/models", dependencies=api_security)
def list_models(
    q: str | None = Query(None),
    category: str | None = Query(None),
    maker: str | None = Query(None),
    date_field: str = Query("model_date"),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    month: int | None = Query(None),
    year: int | None = Query(None),
    sort: str = Query("model_no"),
    include_facets: bool = Query(False),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = _filter_models_query(
        db,
        q,
        category,
        maker,
        date_field=date_field,
        from_date=from_date,
        to_date=to_date,
        month=month,
        year=year,
    )
    total = query.count()
    sort_key = (sort or "model_no").strip().lower()
    if sort_key == "newest":
        query = query.order_by(Model.created_at.desc(), Model.id.desc())
    elif sort_key == "oldest":
        query = query.order_by(Model.created_at.asc(), Model.id.asc())
    elif sort_key == "updated":
        query = query.order_by(Model.updated_at.desc(), Model.id.desc())
    elif sort_key == "cost_desc":
        query = query.order_by(Model.cost.desc(), Model.model_no.asc())
    elif sort_key == "cost_asc":
        query = query.order_by(Model.cost.asc(), Model.model_no.asc())
    else:
        q_clean = (q or "").strip().lower()
        if q_clean:
            rank = case(
                (func.lower(Model.model_no) == q_clean, 0),
                (func.lower(Model.model_no).like(f"{q_clean}%"), 1),
                (func.lower(Model.model_no).like(f"%{q_clean}%"), 2),
                else_=3,
            )
            query = query.order_by(rank.asc(), func.length(Model.model_no).asc(), Model.model_no.asc())
        else:
            query = query.order_by(func.length(Model.model_no).asc(), Model.model_no.asc())

    models = query.offset(offset).limit(limit).all()
    grouped = photos_for_models(db, models)
    resp: dict[str, Any] = {
        "items": [model_dict(model, grouped.get(model.id, [])) for model in models],
        "total": total,
        "limit": limit,
        "offset": offset,
        "has_more": (offset + len(models)) < total,
    }
    if include_facets:
        cats = sorted({r[0] for r in db.query(func.distinct(Model.category)).all() if r[0]})
        makers = sorted({r[0] for r in db.query(func.distinct(Model.maker)).all() if r[0]})
        total_photos = int(db.query(func.count(Photo.id)).scalar() or 0)
        resp["facets"] = {"categories": cats, "makers": makers, "total_photos": total_photos}
    return resp


@app.get("/api/models/export", dependencies=[Depends(require_perm("reports:export"))])
def export_models_excel(
    q: str | None = Query(None),
    category: str | None = Query(None),
    maker: str | None = Query(None),
    date_field: str = Query("model_date"),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    month: int | None = Query(None),
    year: int | None = Query(None),
    include_images: bool = Query(True),
    db: Session = Depends(get_db),
) -> Response:
    models = (
        _filter_models_query(
            db,
            q,
            category,
            maker,
            date_field=date_field,
            from_date=from_date,
            to_date=to_date,
            month=month,
            year=year,
        )
        .order_by(Model.created_at.desc(), Model.id.desc())
        .all()
    )
    grouped = photos_for_models(db, models)
    remarks_map = get_remarks_map(db, "model", [m.model_no for m in models])
    max_photos = max((len(grouped.get(m.id, [])) for m in models), default=1) if include_images else 0
    if include_images and max_photos == 0:
        max_photos = 1

    columns: list[dict[str, Any]] = []
    if include_images:
        for i in range(1, max_photos + 1):
            label = "Image" if max_photos == 1 else f"Image {i}"
            columns.append({"key": f"__img_{i}", "label": label, "type": "image"})
    columns.extend(
        [
            {"key": "model_no", "label": "Model No", "type": "text", "width": 15},
            {"key": "name", "label": "Design Name", "type": "text", "width": 26},
            {"key": "category", "label": "Category", "type": "text", "width": 18},
            {"key": "maker", "label": "Maker", "type": "text", "width": 18},
            {"key": "material", "label": "Material", "type": "text", "width": 20},
            {"key": "cost", "label": "Cost", "type": "currency", "width": 13},
            {"key": "description", "label": "Description", "type": "multiline", "width": 30},
            {"key": "remarks", "label": "Remarks", "type": "multiline", "width": 28},
            {"key": "remarks_history", "label": "Remarks History", "type": "multiline", "width": 34},
            {"key": "photos_count", "label": "Photos", "type": "number", "width": 10},
            {"key": "qr_id", "label": "QR ID", "type": "text", "width": 20},
            {"key": "model_date", "label": "Model Date", "type": "date", "width": 14},
            {"key": "created_at", "label": "Created At", "type": "date", "width": 14},
        ]
    )

    export_rows: list[dict[str, Any]] = []
    for model in models:
        model_photos = grouped.get(model.id, [])
        hist_list = remarks_map.get(model.model_no, [])
        row_obj: dict[str, Any] = {
            "model_no": model.model_no,
            "name": model.name,
            "category": model.category or "",
            "maker": model.maker or "",
            "material": model.material or "",
            "cost": float(model.cost or 0),
            "description": model.description or "",
            "remarks": getattr(model, "remarks", "") or "",
            "remarks_history": format_remarks_history_lines(hist_list),
            "photos_count": len(model_photos),
            "qr_id": model.qr_id,
            "model_date": getattr(model, "model_date", "") or "",
            "created_at": model.created_at.date().isoformat() if model.created_at else "",
        }
        if include_images:
            for i in range(1, max_photos + 1):
                if i <= len(model_photos):
                    ph = model_photos[i - 1]
                    row_obj[f"__img_{i}"] = ph.thumb_path or ph.storage_path
                else:
                    row_obj[f"__img_{i}"] = ""
        export_rows.append(row_obj)

    xlsx_bytes = build_workbook_bytes("Model Catalogue", columns, export_rows, STORAGE_ROOT, thumb_px=88)
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=yindu-model-catalogue.xlsx"},
    )


@app.get("/api/models/{model_no}", dependencies=api_security)
def get_model(model_no: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    if EMBED_ON_UPLOAD:
        try:
            rag.index_models_rag([(model, rows)], STORAGE_ROOT, db_session=db, skip_existing=True)
        except Exception:
            pass
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model)}


@app.patch("/api/models/{model_no}")
def update_model(
    model_no: str,
    request: Request,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("catalogue:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    old_no = model.model_no
    new_no = str((payload.get("model_no") if "model_no" in payload else payload.get("new_model_no")) or "").strip()
    if new_no and new_no != old_no:
        if not MODEL_NO_RE.match(new_no):
            raise HTTPException(status_code=422, detail="Invalid model_no")
        dup = db.query(Model.id).filter(Model.model_no == new_no, Model.id != model.id).first()
        if dup:
            raise HTTPException(status_code=409, detail=f"Model number '{new_no}' already exists")
        model.model_no = new_no
        # Cascade model_no update across related database tables without breaking historical links
        db.query(ExcelRecord).filter(func.lower(ExcelRecord.model_no) == old_no.lower()).update(
            {ExcelRecord.model_no: new_no}, synchronize_session=False
        )
        db.query(Order).filter(or_(Order.model_id == model.id, func.lower(Order.model_no) == old_no.lower())).update(
            {Order.model_id: model.id, Order.model_no: new_no}, synchronize_session=False
        )
        db.query(CostingRecord).filter(or_(CostingRecord.model_id == model.id, func.lower(CostingRecord.model_no) == old_no.lower())).update(
            {CostingRecord.model_id: model.id, CostingRecord.model_no: new_no}, synchronize_session=False
        )
        db.query(CostingWorkItem).filter(or_(CostingWorkItem.model_id == model.id, func.lower(CostingWorkItem.model_no) == old_no.lower())).update(
            {CostingWorkItem.model_id: model.id, CostingWorkItem.model_no: new_no}, synchronize_session=False
        )
        db.query(ModelWorkCategory).filter(ModelWorkCategory.model_id == model.id).update(
            {ModelWorkCategory.model_no: new_no}, synchronize_session=False
        )
        db.query(ModelMaterialRequirement).filter(ModelMaterialRequirement.model_id == model.id).update(
            {ModelMaterialRequirement.model_no: new_no}, synchronize_session=False
        )
        db.query(MaterialAllocation).filter(or_(MaterialAllocation.model_id == model.id, func.lower(MaterialAllocation.model_no) == old_no.lower())).update(
            {MaterialAllocation.model_id: model.id, MaterialAllocation.model_no: new_no}, synchronize_session=False
        )
        db.query(MaterialMovement).filter(func.lower(MaterialMovement.model_no) == old_no.lower()).update(
            {MaterialMovement.model_no: new_no}, synchronize_session=False
        )
        db.query(MonthlyOrderRow).filter(or_(MonthlyOrderRow.model_id == model.id, func.lower(MonthlyOrderRow.model_no) == old_no.lower())).update(
            {MonthlyOrderRow.model_id: model.id, MonthlyOrderRow.model_no: new_no}, synchronize_session=False
        )
        db.query(OrderFollowUp).filter(func.lower(OrderFollowUp.model_no) == old_no.lower()).update(
            {OrderFollowUp.model_no: new_no}, synchronize_session=False
        )
        db.query(SampleDispatch).filter(or_(SampleDispatch.model_id == model.id, func.lower(SampleDispatch.model_no) == old_no.lower())).update(
            {SampleDispatch.model_id: model.id, SampleDispatch.model_no: new_no}, synchronize_session=False
        )
        db.query(PricingRecord).filter(or_(PricingRecord.model_id == model.id, func.lower(PricingRecord.model_no) == old_no.lower())).update(
            {PricingRecord.model_id: model.id, PricingRecord.model_no: new_no}, synchronize_session=False
        )
        db.query(CostingPaper).filter(or_(CostingPaper.model_id == model.id, func.lower(CostingPaper.model_no) == old_no.lower())).update(
            {CostingPaper.model_id: model.id, CostingPaper.model_no: new_no}, synchronize_session=False
        )

    expected_version = payload.get("expected_version")
    cur_version = int(getattr(model, "version", 1) or 1)
    if expected_version is not None and int(expected_version) != cur_version:
        raise HTTPException(
            status_code=409,
            detail="Another employee modified this model. Please refresh to load the latest version before saving.",
        )

    for field in ("name", "category", "maker", "material", "description"):
        if field in payload and payload[field] is not None:
            setattr(model, field, str(payload[field]).strip())
    if "remarks" in payload and payload["remarks"] is not None:
        new_rem = str(payload["remarks"]).strip()
        old_rem = (getattr(model, "remarks", "") or "").strip()
        model.remarks = new_rem
        if new_rem and new_rem != old_rem:
            record_remark_note(db, "model", model.model_no, new_rem, actor, remark_type="update", entity_label=model.model_no)
    if "model_date" in payload and payload["model_date"] is not None:
        raw_md = str(payload["model_date"]).strip()
        model.model_date = normalize_date(raw_md) or raw_md
    if "cost" in payload and payload["cost"] is not None:
        try:
            model.cost = float(payload["cost"])
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail="Invalid cost") from exc
    model.version = cur_version + 1
    model.updated_at = datetime.now(timezone.utc)

    if getattr(model, "ai_metadata_json", ""):
        try:
            ai_meta = json.loads(model.ai_metadata_json or "{}")
            if isinstance(ai_meta, dict) and ai_meta:
                if "name" in payload and payload["name"] is not None:
                    ai_meta["name"] = model.name
                if "category" in payload and payload["category"] is not None:
                    ai_meta["category"] = model.category
                model.ai_metadata_json = json.dumps(ai_meta, ensure_ascii=False)
        except Exception:
            pass

    write_audit_log(
        db,
        actor,
        "Model updated",
        f"{old_no} -> {model.model_no} · {model.name}" if model.model_no != old_no else f"{model.model_no} · {model.name}",
        request.client.host if request.client else "",
    )
    db.commit()
    db.refresh(model)
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    if EMBED_ON_UPLOAD:
        try:
            if model.model_no != old_no:
                rag.delete_model_vectors(old_no, STORAGE_ROOT)
            rag.index_models_rag([(model, rows)], STORAGE_ROOT, db_session=db)
            rag.list_missing_dinov2(db, STORAGE_ROOT, storage_url)
        except Exception:
            pass
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model)}


@app.delete("/api/models/{model_no}")
def delete_model(
    model_no: str,
    request: Request,
    actor: User = Depends(require_perm("catalogue:delete")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    canonical_no = model.model_no
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    photos_snap = [
        {
            "sort_order": int(getattr(p, "sort_order", 0) or 0),
            "storage_path": p.storage_path or "",
            "thumb_path": p.thumb_path or "",
            "cloudinary_public_id": getattr(p, "cloudinary_public_id", "") or "",
            "image_sha256": getattr(p, "image_sha256", "") or "",
            "embedding_json": p.embedding_json or "",
            "embedding_engine": p.embedding_engine or "",
        }
        for p in rows
    ]
    asset_refs = [
        {
            "kind": "photo",
            "storage_path": p.storage_path or "",
            "thumb_path": p.thumb_path or "",
            "cloudinary_public_id": getattr(p, "cloudinary_public_id", "") or "",
        }
        for p in rows
    ]
    preview_url = storage_url(rows[0].thumb_path or rows[0].storage_path) if rows else ""
    m_date = (getattr(model, "model_date", "") or "").strip()
    orig_yr = int(m_date[:4]) if len(m_date) >= 4 and m_date[:4].isdigit() else None
    orig_mo = int(m_date[5:7]) if len(m_date) >= 7 and m_date[5:7].isdigit() else None
    bin_item = move_to_recycle_bin(
        db,
        item_type="model",
        original_id=canonical_no,
        item_name=f"{canonical_no} · {model.name}",
        section="Model Library",
        original_year=orig_yr,
        original_month=orig_mo,
        original_location="Model Library",
        image_preview_url=preview_url,
        snapshot={
            "model": {
                "model_no": canonical_no,
                "name": model.name,
                "category": model.category or "",
                "maker": model.maker or "",
                "material": model.material or "",
                "cost": float(model.cost or 0),
                "description": model.description or "",
                "remarks": getattr(model, "remarks", "") or "",
                "ai_metadata_json": getattr(model, "ai_metadata_json", "") or "",
                "qr_id": model.qr_id,
                "model_date": m_date,
                "version": int(getattr(model, "version", 1) or 1),
            },
            "photos": photos_snap,
        },
        asset_refs=asset_refs,
        actor=actor,
    )
    db.query(Photo).filter(Photo.model_id == model.id).delete(synchronize_session=False)
    db.delete(model)
    write_audit_log(db, actor, "Model moved to Recycle Bin", f"{canonical_no} · {model.name} ({len(rows)} photo(s) preserved)", request.client.host if request.client else "")
    db.commit()
    invalidate_photo_matrix_cache()
    try:
        rag.delete_model_vectors(canonical_no, STORAGE_ROOT)
    except Exception:
        pass
    return {"deleted": canonical_no, "recycle_bin_id": bin_item.id}


@app.delete("/api/models/{model_no}/photos/{photo_id}")
def delete_model_photo(
    model_no: str,
    photo_id: int,
    request: Request,
    actor: User = Depends(require_perm("catalogue:write")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    photo = db.query(Photo).filter(Photo.id == photo_id, Photo.model_id == model.id).one_or_none()
    if photo is None:
        raise HTTPException(status_code=404, detail="Photo not found")
    move_to_recycle_bin(
        db,
        item_type="model_photo",
        original_id=str(photo.id),
        item_name=f"Photo #{int(getattr(photo, 'sort_order', 0) or 0) + 1} · {model.model_no}",
        section="Model Photos",
        original_parent_id=model.id,
        original_location=f"Model {model.model_no}",
        image_preview_url=storage_url(photo.thumb_path or photo.storage_path),
        snapshot={
            "model_no": model.model_no,
            "photo": {
                "model_id": model.id,
                "sort_order": int(getattr(photo, "sort_order", 0) or 0),
                "storage_path": photo.storage_path or "",
                "thumb_path": photo.thumb_path or "",
                "cloudinary_public_id": getattr(photo, "cloudinary_public_id", "") or "",
                "image_sha256": getattr(photo, "image_sha256", "") or "",
                "embedding_json": photo.embedding_json or "",
                "embedding_engine": photo.embedding_engine or "",
            },
        },
        asset_refs=[
            {
                "kind": "photo",
                "storage_path": photo.storage_path or "",
                "thumb_path": photo.thumb_path or "",
                "cloudinary_public_id": getattr(photo, "cloudinary_public_id", "") or "",
            }
        ],
        actor=actor,
    )
    db.delete(photo)
    model.updated_at = datetime.now(timezone.utc)
    write_audit_log(db, actor, "Photo moved to Recycle Bin", f"{model.model_no} · photo #{photo_id}", request.client.host if request.client else "")
    db.commit()
    invalidate_photo_matrix_cache()
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    if EMBED_ON_UPLOAD:
        try:
            rag.delete_model_vectors(model.model_no, STORAGE_ROOT)
            if rows:
                rag.index_models_rag([(model, rows)], STORAGE_ROOT, db_session=db)
                rag.list_missing_dinov2(db, STORAGE_ROOT, storage_url)
        except Exception:
            pass
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model)}


@app.put("/api/models/{model_no}/photos/{photo_id}", dependencies=[Depends(require_perm("catalogue:write"))])
async def replace_model_photo(
    model_no: str,
    photo_id: int,
    photo: UploadFile = File(...),
    dinov2_vec_json: str = Form(""),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    old_photo = db.query(Photo).filter(Photo.id == photo_id, Photo.model_id == model.id).one_or_none()
    if old_photo is None:
        raise HTTPException(status_code=404, detail="Photo not found")

    cvec = None
    if dinov2_vec_json.strip() and not ai.server_vision_available():
        vecs = _parse_client_dinov2_list(f"[{dinov2_vec_json}]" if not dinov2_vec_json.strip().startswith("[[") else dinov2_vec_json)
        if vecs and vecs[0]:
            cvec = vecs[0]

    old_sort = int(getattr(old_photo, "sort_order", 0) or 0)
    new_photo = await save_photo(db, model, photo, precomputed_vector=cvec, sort_order=old_sort)
    delete_photo_files(old_photo)
    db.delete(old_photo)
    model.updated_at = datetime.now(timezone.utc)
    db.commit()
    invalidate_photo_matrix_cache()
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    if EMBED_ON_UPLOAD:
        try:
            rag.delete_model_vectors(model.model_no, STORAGE_ROOT)
            rag.index_models_rag([(model, rows)], STORAGE_ROOT, db_session=db)
            if cvec:
                rag.upsert_dinov2_vectors([(model, new_photo, cvec)], STORAGE_ROOT, db_session=db)
        except Exception:
            pass
    return {"model": model_dict(model, rows), "replaced_photo": photo_dict(new_photo, model), "qr_payload": qr_payload(model)}


@app.patch("/api/models/{model_no}/photos/reorder", dependencies=[Depends(require_perm("catalogue:write"))])
def reorder_model_photos(
    model_no: str,
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    photo_ids = payload.get("photo_ids")
    if not isinstance(photo_ids, list):
        raise HTTPException(status_code=422, detail="photo_ids must be a list of integers")
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    by_id = {p.id: p for p in rows}
    ordered: list[Photo] = []
    seen: set[int] = set()
    for raw_id in photo_ids:
        try:
            pid = int(raw_id)
        except (TypeError, ValueError):
            continue
        if pid in by_id and pid not in seen:
            ordered.append(by_id[pid])
            seen.add(pid)
    for p in rows:
        if p.id not in seen:
            ordered.append(p)
    for idx, p in enumerate(ordered):
        p.sort_order = idx
    model.updated_at = datetime.now(timezone.utc)
    db.commit()
    return {"model": model_dict(model, ordered), "qr_payload": qr_payload(model)}


@app.post("/api/models/{model_no}/photos", status_code=201, dependencies=[Depends(require_perm("catalogue:write"))])
async def add_model_photos(
    model_no: str,
    photos: list[UploadFile] = File(...),
    dinov2_vecs_json: str = Form(""),
    background_embed: bool = Form(False),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    if not photos:
        raise HTTPException(status_code=422, detail="At least one photo is required")
    client_vecs = _parse_client_dinov2_list(dinov2_vecs_json) if not ai.server_vision_available() else []
    max_sort = db.query(func.coalesce(func.max(Photo.sort_order), -1)).filter(Photo.model_id == model.id).scalar()
    next_sort = int(max_sort if max_sort is not None else -1) + 1
    saved: list[Photo] = []
    client_items: list[tuple[Model, Photo, list[float]]] = []
    try:
        for idx, upload in enumerate(photos):
            cvec = client_vecs[idx] if idx < len(client_vecs) and client_vecs[idx] else None
            embed_now = False if (background_embed and cvec is None) else None
            ph = await save_photo(db, model, upload, precomputed_vector=cvec, sort_order=next_sort + idx, embed_now=embed_now)
            saved.append(ph)
            if cvec:
                client_items.append((model, ph, cvec))
        model.updated_at = datetime.now(timezone.utc)
        db.commit()
        invalidate_photo_matrix_cache()
    except HTTPException:
        db.rollback()
        for photo in saved:
            delete_photo_files(photo)
        raise
    except Exception as exc:
        db.rollback()
        for photo in saved:
            delete_photo_files(photo)
        raise HTTPException(status_code=500, detail=f"Could not add photos: {exc}") from exc
    all_rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    if EMBED_ON_UPLOAD:
        try:
            if client_items:
                rag.upsert_dinov2_vectors(client_items, STORAGE_ROOT, db_session=db)
            if background_embed:
                rag.upsert_parent_docs([(model, all_rows)])
                rag.enqueue_model_index([model.id], STORAGE_ROOT)
            else:
                rag.index_models_rag([(model, all_rows)], STORAGE_ROOT, db_session=db)
        except Exception:
            pass
    return {"photos": [photo_dict(photo, model) for photo in saved], "model": model_dict(model, all_rows), "background_embedding": bool(background_embed and EMBED_ON_UPLOAD)}


@app.get("/api/models/{model_no}/history", dependencies=api_security)
def get_model_history(
    model_no: str,
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    pat = f"%{model.model_no}%"
    logs = (
        db.query(AuditLog)
        .filter(AuditLog.detail.ilike(pat))
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .limit(limit)
        .all()
    )
    return {
        "model_no": model.model_no,
        "version": int(getattr(model, "version", 1) or 1),
        "updated_at": model.updated_at.isoformat() if getattr(model, "updated_at", None) else None,
        "items": [
            {
                "id": log.id,
                "action": log.action,
                "detail": log.detail,
                "user_name": log.user_name or log.username,
                "role": log.role,
                "created_at": log.created_at.isoformat() if log.created_at else None,
            }
            for log in logs
        ],
    }


@app.get("/api/photos/embed-status", dependencies=api_security)
def get_photo_embed_status(db: Session = Depends(get_db)) -> dict[str, Any]:
    total = int(db.query(func.count(Photo.id)).scalar() or 0)
    embedded = int(db.query(func.count(Photo.id)).filter(Photo.embedding_json != "").scalar() or 0)
    missing = max(0, total - embedded)
    return {
        "total_photos": total,
        "embedded_photos": embedded,
        "missing_photos": missing,
        "coverage_pct": round((embedded / total * 100.0), 1) if total else 100.0,
        "job": rag.get_index_job_status(),
    }


@app.post("/api/photos/embed-missing", dependencies=[Depends(require_perm("catalogue:write"))])
def trigger_embed_missing(
    limit: int = Query(500, ge=1, le=5000),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    missing_model_ids = [
        mid
        for (mid,) in db.query(func.distinct(Photo.model_id))
        .filter(or_(Photo.embedding_json.is_(None), Photo.embedding_json == ""))
        .limit(limit)
        .all()
        if mid is not None
    ]
    if not missing_model_ids:
        return {"queued_models": 0, "message": "All photos are already indexed."}
    rag.enqueue_model_index(missing_model_ids, STORAGE_ROOT)
    return {"queued_models": len(missing_model_ids), "message": f"Queued {len(missing_model_ids)} model(s) for background embedding."}


@app.get("/api/photos", dependencies=api_security)
def list_photos(
    model_no: str | None = Query(None),
    embedded: bool | None = Query(None),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(Photo).join(Model, Photo.model_id == Model.id)
    if model_no:
        query = query.filter(Model.model_no == model_no.strip())
    if embedded is True:
        query = query.filter(Photo.embedding_json != "")
    elif embedded is False:
        query = query.filter(or_(Photo.embedding_json.is_(None), Photo.embedding_json == ""))
    total = query.count()
    rows = query.order_by(Photo.sort_order.asc(), Photo.id.asc()).offset(offset).limit(limit).all()
    model_ids = {row.model_id for row in rows}
    models = {model.id: model for model in db.query(Model).filter(Model.id.in_(model_ids)).all()} if model_ids else {}
    return {
        "items": [photo_dict(photo, models.get(photo.model_id)) for photo in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@app.post("/api/photos/index", dependencies=[Depends(require_perm("catalogue:write"))])
def index_photos(
    payload: dict[str, Any] | None = Body(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    payload = payload or {}
    photo_id = payload.get("photo_id") or payload.get("id")
    model_no = payload.get("model_no")
    force = bool(payload.get("force", False))

    query = db.query(Photo)
    if photo_id:
        query = query.filter(Photo.id == int(photo_id))
    if model_no:
        model = get_model_or_404(db, str(model_no))
        query = query.filter(Photo.model_id == model.id)
    rows = query.order_by(Photo.id.asc()).all()

    indexed = 0
    skipped = 0
    errors: list[dict[str, Any]] = []
    for photo in rows:
        needs_index = force or not photo.embedding_json or photo.embedding_engine == "pillow-fallback"
        if not needs_index:
            skipped += 1
            continue
        try:
            embed_photo(photo)
            indexed += 1
        except Exception as exc:
            errors.append({"photo_id": photo.id, "error": str(exc)})
    db.commit()
    invalidate_photo_matrix_cache()
    return {"indexed": indexed, "skipped": skipped, "errors": errors, "ai": ai.engine_info()}


_search_matrix_lock = threading.Lock()
_search_matrix_cache: dict[str, Any] = {"sig": None, "matrix": None, "photo_ids": [], "model_ids": [], "checked_at": 0.0}
_SEARCH_MATRIX_TTL = float(os.getenv("RAG_CACHE_TTL_SECONDS", "20"))


def invalidate_photo_matrix_cache() -> None:
    with _search_matrix_lock:
        _search_matrix_cache["checked_at"] = 0.0
        _search_matrix_cache["sig"] = None


def _get_cached_photo_matrix(db: Session):
    """Cached L2-normalized NumPy matrix for fast cosine search across up to 100k photos."""
    import time
    import numpy as np

    now_mono = time.monotonic()
    with _search_matrix_lock:
        if (
            _search_matrix_cache["matrix"] is not None
            and _search_matrix_cache["sig"] is not None
            and (now_mono - float(_search_matrix_cache.get("checked_at") or 0.0)) < _SEARCH_MATRIX_TTL
        ):
            return _search_matrix_cache["matrix"], _search_matrix_cache["photo_ids"], _search_matrix_cache["model_ids"]

    count, max_id = db.query(func.count(Photo.id), func.coalesce(func.max(Photo.id), 0)).filter(Photo.embedding_json != "").one()
    sig = (int(count or 0), int(max_id or 0), VECTOR_DIM)
    with _search_matrix_lock:
        if _search_matrix_cache["sig"] == sig and _search_matrix_cache["matrix"] is not None:
            _search_matrix_cache["checked_at"] = now_mono
            return _search_matrix_cache["matrix"], _search_matrix_cache["photo_ids"], _search_matrix_cache["model_ids"]

    rows = db.query(Photo.id, Photo.model_id, Photo.embedding_json).filter(Photo.embedding_json != "").order_by(Photo.id.asc()).all()
    vecs: list[list[float]] = []
    pids: list[int] = []
    mids: list[int] = []
    for pid, mid, raw in rows:
        try:
            v = json.loads(raw or "[]")
        except Exception:
            continue
        if isinstance(v, list) and len(v) == VECTOR_DIM:
            vecs.append(v)
            pids.append(int(pid))
            mids.append(int(mid))
    if not vecs:
        return None, [], []
    mat = np.asarray(vecs, dtype=np.float32)
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    mat = mat / norms
    with _search_matrix_lock:
        _search_matrix_cache["sig"] = sig
        _search_matrix_cache["matrix"] = mat
        _search_matrix_cache["photo_ids"] = pids
        _search_matrix_cache["model_ids"] = mids
        _search_matrix_cache["checked_at"] = now_mono
    return mat, pids, mids


def _model_costing_summary_map(db: Session, model_ids: list[int]) -> dict[int, dict[str, Any]]:
    if not model_ids:
        return {}
    out: dict[int, dict[str, Any]] = {}
    cost_rows = (
        db.query(CostingRecord)
        .filter(CostingRecord.model_id.in_(model_ids))
        .order_by(CostingRecord.updated_at.desc(), CostingRecord.id.desc())
        .all()
    )
    for c in cost_rows:
        if not c.model_id:
            continue
        cur = out.setdefault(
            c.model_id,
            {
                "costing_count": 0,
                "latest_costing_total": None,
                "latest_costing_per_piece": None,
                "latest_costing_status": None,
                "latest_costing_code": None,
                "work_categories": [],
            },
        )
        cur["costing_count"] += 1
        if cur["latest_costing_code"] is None or (c.status == "Confirmed" and cur["latest_costing_status"] != "Confirmed"):
            cur["latest_costing_total"] = float(c.total_cost or 0.0)
            cur["latest_costing_per_piece"] = float(c.cost_per_piece or 0.0)
            cur["latest_costing_status"] = c.status
            cur["latest_costing_code"] = c.costing_code

    wc_rows = (
        db.query(ModelWorkCategory.model_id, ModelWorkCategory.work_type, ModelWorkCategory.subcategory)
        .filter(ModelWorkCategory.model_id.in_(model_ids))
        .all()
    )
    for mid, wt, sub in wc_rows:
        if not mid:
            continue
        cur = out.setdefault(
            mid,
            {
                "costing_count": 0,
                "latest_costing_total": None,
                "latest_costing_per_piece": None,
                "latest_costing_status": None,
                "latest_costing_code": None,
                "work_categories": [],
            },
        )
        label = wt or sub
        if label and label not in cur["work_categories"]:
            cur["work_categories"].append(label)
    return out


@app.post("/api/search/image", dependencies=api_security)
async def search_image(
    file: UploadFile = File(...),
    top_k: int = Form(12),
    offset: int = Form(0),
    exclude_model_no: str | None = Form(None),
    exclude_photo_id: int | None = Form(None),
    exclude_query_image: bool = Form(False),
    same_threshold: float = Form(0.90),
    group_by_model: bool = Form(True),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if top_k < 1 or top_k > 100:
        raise HTTPException(status_code=422, detail="top_k must be between 1 and 100")
    data = _read_limited_bytes(await file.read(), MAX_IMAGE_BYTES, "Search image")
    if not data:
        raise HTTPException(status_code=400, detail="Empty search image")
    query_sha256 = hashlib.sha256(data).hexdigest()
    excluded_model_ids: set[int] = set()
    excluded_photo_ids: set[int] = set()
    if exclude_photo_id is not None:
        excluded_photo_ids.add(int(exclude_photo_id))
    if exclude_query_image:
        for pid, mid in db.query(Photo.id, Photo.model_id).filter(Photo.image_sha256 == query_sha256).all():
            excluded_photo_ids.add(int(pid))
            excluded_model_ids.add(int(mid))
    try:
        with Image.open(io.BytesIO(data)) as image:
            image.load()
            rgb = image.convert("RGB")
            query_views: list[list[float]] = []
            if ai.AI_ENGINE != "openclip" and ai.server_vision_available():
                try:
                    query_views = ai.embed_dinov2_views(rgb, multi_view=True)
                    query_result = {
                        "vector": query_views[0],
                        "engine": f"dinov2:{ai.DINOV2_MODEL}",
                        "dim": len(query_views[0]),
                    }
                except Exception:
                    query_result = ai.embed_image(rgb)
                    query_views = [query_result["vector"]]
            else:
                query_result = ai.embed_image(rgb)
                query_views = [query_result["vector"]]
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Unsupported or corrupt search image") from exc

    query_vector = query_result["vector"]
    candidates: list[tuple[float, Photo]] = []
    backend = "python-json"

    if IS_POSTGRES and Vector is not None and len(query_vector) == VECTOR_DIM and hasattr(Photo, "embedding"):
        try:
            view_weights = [1.0, 0.985, 0.97] if len(query_views) >= 3 else [1.0, 0.97]
            best_by_id: dict[int, tuple[float, Photo]] = {}
            for qv, vw in zip(query_views, view_weights):
                if len(qv) != VECTOR_DIM:
                    continue
                distance = Photo.embedding.cosine_distance(qv)
                rows = (
                    db.query(Photo, distance.label("distance"))
                    .filter(Photo.embedding.isnot(None))
                    .order_by(distance)
                    .limit(max(top_k * 5, 50))
                    .all()
                )
                for photo, dist in rows:
                    if photo.id in excluded_photo_ids or photo.model_id in excluded_model_ids:
                        continue
                    sc = max(0.0, min(1.0, (1.0 - float(dist)) * vw))
                    cur = best_by_id.get(photo.id)
                    if cur is None or sc > cur[0]:
                        best_by_id[photo.id] = (sc, photo)
            if best_by_id:
                candidates = sorted(best_by_id.values(), key=lambda item: item[0], reverse=True)
                backend = "pgvector"
        except Exception:
            db.rollback()
            candidates = []

    if not candidates:
        view_weights = [1.0, 0.985, 0.97] if len(query_views) >= 3 else [1.0, 0.97]
        try:
            import numpy as np

            mat, pids, mids = _get_cached_photo_matrix(db)
            if mat is not None and len(pids) > 0:
                best_scores = np.full(len(pids), -1.0, dtype=np.float32)
                for qv, vw in zip(query_views, view_weights):
                    if len(qv) != VECTOR_DIM:
                        continue
                    q_arr = np.asarray(qv, dtype=np.float32)
                    q_norm = float(np.linalg.norm(q_arr)) or 1.0
                    scores = (mat @ (q_arr / q_norm)) * float(vw)
                    best_scores = np.maximum(best_scores, scores)
                top_n = min(len(pids), max((offset + top_k) * 5, 100))
                if top_n < len(pids):
                    top_idx = np.argpartition(best_scores, -top_n)[-top_n:]
                    top_idx = top_idx[np.argsort(best_scores[top_idx])[::-1]]
                else:
                    top_idx = np.argsort(best_scores)[::-1]
                chosen_pids = [
                    pids[i]
                    for i in top_idx
                    if pids[i] not in excluded_photo_ids and mids[i] not in excluded_model_ids
                ]
                photo_map = (
                    {p.id: p for p in db.query(Photo).filter(Photo.id.in_(chosen_pids)).all()}
                    if chosen_pids
                    else {}
                )
                for i in top_idx:
                    pid = pids[i]
                    mid = mids[i]
                    if pid in excluded_photo_ids or mid in excluded_model_ids:
                        continue
                    ph = photo_map.get(pid)
                    if ph is not None:
                        candidates.append((max(0.0, float(best_scores[i])), ph))
                backend = "numpy-cached"
        except Exception:
            candidates = []

    if not candidates:
        view_weights = [1.0, 0.985, 0.97] if len(query_views) >= 3 else [1.0, 0.97]
        rows = db.query(Photo).filter(Photo.embedding_json != "").all()
        for photo in rows:
            if photo.id in excluded_photo_ids or photo.model_id in excluded_model_ids:
                continue
            try:
                vector = json.loads(photo.embedding_json or "[]")
            except Exception:
                continue
            best_sc = 0.0
            for qv, vw in zip(query_views, view_weights):
                if len(vector) == len(qv):
                    best_sc = max(best_sc, ai.cosine(qv, vector) * vw)
            candidates.append((max(0.0, best_sc), photo))
        candidates.sort(key=lambda item: item[0], reverse=True)

    model_ids = list({photo.model_id for _, photo in candidates})
    models = {model.id: model for model in db.query(Model).filter(Model.id.in_(model_ids)).all()} if model_ids else {}
    cost_map = _model_costing_summary_map(db, model_ids)
    all_results: list[dict[str, Any]] = []
    seen_models: set[int] = set()
    for score, photo in candidates:
        if photo.id in excluded_photo_ids or photo.model_id in excluded_model_ids:
            continue
        model = models.get(photo.model_id)
        if exclude_model_no and model is not None and model.model_no.lower() == exclude_model_no.strip().lower():
            continue
        if group_by_model and model is not None:
            if model.id in seen_models:
                continue
            seen_models.add(model.id)
        item = photo_dict(photo, model)
        csum = cost_map.get(photo.model_id, {})
        item["score"] = round(score, 6)
        item["match_pct"] = round(score * 100, 2)
        item["match_tier"] = "same" if score >= same_threshold else "similar"
        item["costing_summary"] = csum
        all_results.append(item)
        if len(all_results) >= offset + top_k + 1:
            break

    results = all_results[offset : offset + top_k]
    has_more = len(all_results) > offset + top_k
    same_count = sum(1 for r in results if r["match_tier"] == "same")
    return {
        "query_engine": query_result["engine"],
        "query_dim": query_result["dim"],
        "fallback_errors": query_result.get("fallback_errors", []),
        "search_backend": backend,
        "same_threshold": same_threshold,
        "same_count": same_count,
        "similar_count": len(results) - same_count,
        "offset": offset,
        "limit": top_k,
        "has_more": has_more,
        "results": results,
    }


@app.get("/api/rag/status", dependencies=api_security)
def get_rag_status() -> dict[str, Any]:
    return rag.rag_status(STORAGE_ROOT)


@app.post("/api/ai/extract-metadata", dependencies=api_security)
async def ai_extract_metadata(
    file: UploadFile = File(...),
    provider: str = Form("auto"),
) -> dict[str, Any]:
    data = _read_limited_bytes(await file.read(), MAX_IMAGE_BYTES, "Image upload")
    if not data:
        raise HTTPException(status_code=400, detail="Empty image upload")
    try:
        metadata = rag.extract_image_metadata(data, provider=provider)
        return {"metadata": metadata}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"LLM metadata extraction failed: {exc}") from exc


@app.post("/api/rag/index", dependencies=[Depends(require_perm("catalogue:write"))])
def index_rag_store(
    payload: dict[str, Any] | None = Body(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    payload = payload or {}
    model_no = str(payload.get("model_no") or "").strip()
    vector_store = str(payload.get("vector_store") or "").strip() or None
    extract_metadata = bool(payload.get("extract_metadata", False))
    llm_provider = str(payload.get("llm_provider") or "").strip() or None

    query = db.query(Model)
    if model_no:
        query = query.filter(Model.model_no == model_no)
    models = query.order_by(Model.model_no.asc()).all()
    grouped = photos_for_models(db, models)
    pairs = [(m, grouped.get(m.id, [])) for m in models]

    try:
        result = rag.index_models_rag(
            pairs,
            STORAGE_ROOT,
            vector_store=vector_store,
            extract_metadata=extract_metadata,
            llm_provider=llm_provider,
            db_session=db,
        )
        return {**result, "status": rag.rag_status(STORAGE_ROOT)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MultiVector indexing failed: {exc}") from exc


@app.post("/api/rag/index-job", dependencies=[Depends(require_perm("catalogue:write"))])
def start_rag_index_job(payload: dict[str, Any] | None = Body(default=None)) -> dict[str, Any]:
    payload = payload or {}
    vector_store = str(payload.get("vector_store") or "chroma").strip() or "chroma"
    extract_metadata = bool(payload.get("extract_metadata", True))
    llm_provider = str(payload.get("llm_provider") or "").strip() or None
    only_missing_metadata = bool(payload.get("only_missing_metadata", True))
    reindex_dinov2 = bool(payload.get("reindex_dinov2", True))
    job = rag.start_background_index_job(
        STORAGE_ROOT,
        vector_store=vector_store,
        extract_metadata=extract_metadata,
        llm_provider=llm_provider,
        only_missing_metadata=only_missing_metadata,
        reindex_dinov2=reindex_dinov2,
    )
    return {"job": job, "status": rag.rag_status(STORAGE_ROOT)}


@app.get("/api/rag/index-job", dependencies=api_security)
def get_rag_index_job() -> dict[str, Any]:
    return {"job": rag.get_index_job_status(), "status": rag.rag_status(STORAGE_ROOT)}


@app.delete("/api/rag/index-job", dependencies=[Depends(require_perm("catalogue:write"))])
def stop_rag_index_job() -> dict[str, Any]:
    return {"job": rag.cancel_index_job(), "status": rag.rag_status(STORAGE_ROOT)}


@app.get("/api/rag/missing-dinov2", dependencies=api_security)
def get_missing_dinov2(
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    res = rag.list_missing_dinov2(db, STORAGE_ROOT, storage_url)
    return {
        "synced": res["synced"],
        "total_missing": res["total_missing"],
        "missing": res["missing"][:limit],
    }


@app.post("/api/rag/upsert-dinov2", dependencies=[Depends(require_perm("catalogue:write"))])
def upsert_dinov2_from_client(
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    raw_items = payload.get("items") or []
    if not isinstance(raw_items, list) or not raw_items:
        raise HTTPException(status_code=400, detail="Provide non-empty items list")
    photo_ids = [int(it["photo_id"]) for it in raw_items if isinstance(it, dict) and it.get("photo_id") is not None]
    photos_by_id = {p.id: p for p in db.query(Photo).filter(Photo.id.in_(photo_ids)).all()} if photo_ids else {}
    model_ids = {p.model_id for p in photos_by_id.values()}
    models_by_id = {m.id: m for m in db.query(Model).filter(Model.id.in_(model_ids)).all()} if model_ids else {}
    to_save: list[tuple[Model, Photo, list[float]]] = []
    for it in raw_items:
        if not isinstance(it, dict):
            continue
        pid = it.get("photo_id")
        vec = it.get("vector")
        if pid is None or not isinstance(vec, list) or len(vec) != VECTOR_DIM:
            continue
        ph = photos_by_id.get(int(pid))
        m = models_by_id.get(ph.model_id) if ph else None
        if ph and m:
            to_save.append((m, ph, [float(x) for x in vec]))
    added = rag.upsert_dinov2_vectors(to_save, STORAGE_ROOT, db_session=db)
    return {"upserted": added, "status": rag.rag_status(STORAGE_ROOT)}


@app.post("/api/rag/search", dependencies=api_security)
async def search_rag(
    file: UploadFile | None = File(None),
    query: str = Form(""),
    vector_store: str = Form(""),
    mode: str = Form("hybrid"),
    preset: str = Form("balanced"),
    llm_provider: str = Form("auto"),
    category: str = Form(""),
    maker: str = Form(""),
    min_cost: str = Form(""),
    max_cost: str = Form(""),
    min_score: float = Form(0.0),
    crop: str = Form(""),
    smart_query: bool = Form(True),
    rerank: bool = Form(False),
    source_model_no: str = Form(""),
    top_k: int = Form(12),
    exclude_model_no: str = Form(""),
    exclude_photo_id: int | None = Form(None),
    exclude_query_image: bool = Form(False),
    dinov2_vecs_json: str = Form(""),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if top_k < 1 or top_k > 100:
        raise HTTPException(status_code=422, detail="top_k must be between 1 and 100")
    image_bytes: bytes | None = None
    if file is not None:
        image_bytes = _read_limited_bytes(await file.read(), MAX_IMAGE_BYTES, "Query image")
        if not image_bytes:
            image_bytes = None

    def _opt_float(raw: str) -> float | None:
        s = (raw or "").strip()
        if not s:
            return None
        try:
            return float(s)
        except ValueError:
            return None

    min_cost_val = _opt_float(min_cost)
    max_cost_val = _opt_float(max_cost)
    crop_box: list[float] | None = None
    if crop.strip():
        try:
            parsed_crop = json.loads(crop)
            if isinstance(parsed_crop, list) and len(parsed_crop) == 4:
                crop_box = [float(v) for v in parsed_crop]
        except Exception:
            crop_box = None

    query_dinov2_vecs: list[list[float]] | None = None
    if dinov2_vecs_json.strip():
        try:
            parsed_vecs = json.loads(dinov2_vecs_json)
            if isinstance(parsed_vecs, list) and parsed_vecs:
                valid = [
                    [float(x) for x in row]
                    for row in parsed_vecs[:4]
                    if isinstance(row, list) and len(row) == VECTOR_DIM
                ]
                if valid:
                    query_dinov2_vecs = valid
        except Exception:
            query_dinov2_vecs = None

    has_filters = bool(category.strip() or maker.strip() or min_cost_val is not None or max_cost_val is not None)
    if not image_bytes and not query_dinov2_vecs and not query.strip() and not has_filters:
        raise HTTPException(status_code=400, detail="Provide an image file, a text query, or search filters")

    try:
        rag_res = rag.search_multivector(
            STORAGE_ROOT,
            image_bytes=image_bytes,
            query_text=query.strip(),
            vector_store=vector_store.strip() or None,
            mode=mode.strip() or "hybrid",
            preset=preset.strip() or "balanced",
            llm_provider=llm_provider.strip() or None,
            category=category.strip(),
            maker=maker.strip(),
            min_cost=min_cost_val,
            max_cost=max_cost_val,
            min_score=float(min_score or 0.0),
            crop_box=crop_box,
            smart_query=smart_query,
            rerank=rerank,
            source_model_no=source_model_no.strip(),
            top_k=top_k + (4 if (exclude_model_no or exclude_query_image) else 0),
            query_dinov2_vecs=query_dinov2_vecs,
            exclude_model_no=exclude_model_no.strip(),
            exclude_photo_id=exclude_photo_id,
            exclude_query_image=exclude_query_image,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MultiVector search failed: {exc}") from exc

    hit_nos = [h["model_no"] for h in rag_res["hits"]]
    models = db.query(Model).filter(Model.model_no.in_(hit_nos)).all() if hit_nos else []
    by_no = {m.model_no: m for m in models}
    grouped = photos_for_models(db, models)
    cost_map = _model_costing_summary_map(db, [m.id for m in models])

    enriched = []
    for h in rag_res["hits"]:
        if exclude_model_no and h["model_no"] == exclude_model_no.strip():
            continue
        m = by_no.get(h["model_no"])
        if m is None:
            continue
        photos = grouped.get(m.id, [])
        by_photo_id = {p.id: p for p in photos}
        matched_photo = by_photo_id.get(h.get("matched_photo_id")) or (photos[0] if photos else None)
        matched_photo_url = ""
        if matched_photo is not None:
            matched_photo_url = storage_url(matched_photo.thumb_path or matched_photo.storage_path)
        elif h.get("matched_thumb_path"):
            matched_photo_url = storage_url(h["matched_thumb_path"])
        elif h.get("matched_photo_path"):
            matched_photo_url = storage_url(h["matched_photo_path"])
        enriched.append(
            {
                "model": model_dict(m, photos),
                "score": h["score"],
                "match_pct": h["match_pct"],
                "visual_score": h["visual_score"],
                "openclip_score": h.get("openclip_score", 0.0),
                "dinov2_score": h.get("dinov2_score", 0.0),
                "metadata_score": h["metadata_score"],
                "lexical_score": h.get("lexical_score", 0.0),
                "llm_score": h.get("llm_score"),
                "match_reason": h.get("match_reason", ""),
                "matched_attrs": h.get("matched_attrs", []),
                "matched_photo_id": h.get("matched_photo_id"),
                "matched_photo_url": matched_photo_url,
                "costing_summary": cost_map.get(m.id, {}),
            }
        )
        if len(enriched) >= top_k:
            break

    return {
        "vector_store": rag_res["vector_store"],
        "mode": rag_res["mode"],
        "preset": rag_res.get("preset", "balanced"),
        "reranked": rag_res.get("reranked", False),
        "dinov2_query_used": bool(rag_res.get("dinov2_query_used", False)),
        "query_metadata": rag_res["query_metadata"],
        "query_analysis": rag_res.get("query_analysis"),
        "timing_ms": rag_res.get("timing_ms"),
        "warnings": rag_res["warnings"],
        "results": enriched,
    }


def make_qr_png(payload: str) -> bytes:
    if qrcode is None:
        raise HTTPException(status_code=503, detail="QR library is not installed")
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=10, border=4)
    qr.add_data(payload)
    qr.make(fit=True)
    image = qr.make_image(fill_color="black", back_color="white")
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


@app.get("/api/qr/{qr_id}", dependencies=api_security)
def get_by_qr(qr_id: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    cleaned = (qr_id or "").strip()
    model = db.query(Model).filter(or_(Model.qr_id == cleaned, Model.model_no == cleaned)).one_or_none()
    if model is None and cleaned:
        low = cleaned.lower()
        model = db.query(Model).filter(or_(func.lower(Model.qr_id) == low, func.lower(Model.model_no) == low)).first()
    if model is None:
        raise HTTPException(status_code=404, detail="QR code not found")
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.sort_order.asc(), Photo.id.asc()).all()
    if EMBED_ON_UPLOAD:
        try:
            rag.index_models_rag([(model, rows)], STORAGE_ROOT, db_session=db, skip_existing=True)
        except Exception:
            pass
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model)}


@app.get("/api/models/{model_no}/qr.png", dependencies=api_security)
def get_model_qr_png(model_no: str, db: Session = Depends(get_db)) -> Response:
    model = get_model_or_404(db, model_no)
    return Response(content=make_qr_png(qr_payload(model)), media_type="image/png")


HEADER_ALIASES: dict[str, set[str]] = {
    "model_no": {"model no", "model number", "model", "design no", "design number", "design code", "item no", "code", "sku", "article"},
    "design_name": {"design name", "name", "design", "product", "product name", "item", "item name", "particulars"},
    "category": {"category", "design category", "type", "collection"},
    "maker": {"maker", "artisan", "worker", "tailor", "karigar", "prepared by"},
    "material": {"material", "materials", "raw material", "fabric", "fabric type"},
    "customer": {"customer", "customer name", "client", "buyer", "buyer name", "party"},
    "qty": {"qty", "quantity", "required qty", "required quantity", "pcs", "pieces", "amount", "nos", "numbers", "count"},
    "status": {"status", "order status", "state", "stage"},
    "order_date": {"order date", "order dt", "ordered date", "booking date", "order placed date", "date of order", "date"},
    "dispatch_date": {"material dispatch date", "dispatch date", "dispatch dt", "dispatched date", "sent date", "delivery date", "delivered date"},
}
ALIAS_TO_FIELD = {alias: field for field, aliases in HEADER_ALIASES.items() for alias in aliases}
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
    "%Y-%m-%d %H:%M:%S",
    "%d/%m/%Y %H:%M:%S",
)


def normalize_header(value: Any) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", str(value or "").lower())).strip()


def normalize_date(value: Any) -> str:
    if value is None or value == "":
        return ""
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, (int, float)) and 20000 < value < 80000:
        from openpyxl.utils.datetime import from_excel

        try:
            dt = from_excel(value)
            if isinstance(dt, datetime):
                return dt.date().isoformat()
            if isinstance(dt, date):
                return dt.isoformat()
        except Exception:
            pass
    text = str(value).strip()
    if not text:
        return ""
    if len(text) >= 10 and re.match(r"^\d{4}-\d{2}-\d{2}", text):
        return text[:10]
    for pattern in DATE_PATTERNS:
        try:
            return datetime.strptime(text, pattern).date().isoformat()
        except ValueError:
            continue
    return ""


def serializable(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.date().isoformat() if value.hour == 0 and value.minute == 0 and value.second == 0 else value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    return value


def _str_val(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def record_signature(model_no: str, values: dict[str, Any], order_date: str, dispatch_date: str) -> tuple[str, ...]:
    def clean(key: str) -> str:
        return str(values.get(key) or "").strip().lower()

    return (
        clean("model_no") or model_no.strip().lower(),
        order_date,
        dispatch_date,
        clean("qty"),
        clean("customer"),
    )


def existing_signatures(db: Session, model_no: str) -> set[tuple[str, ...]]:
    signatures: set[tuple[str, ...]] = set()
    rows = db.query(ExcelRecord).filter(ExcelRecord.model_no == model_no).all()
    for row in rows:
        try:
            payload = json.loads(row.payload_json or "{}")
        except Exception:
            payload = {}
        values = {ALIAS_TO_FIELD.get(normalize_header(k), ""): v for k, v in payload.items()}
        if row.qty and not values.get("qty"):
            values["qty"] = row.qty
        if row.customer and not values.get("customer"):
            values["customer"] = row.customer
        signatures.add(record_signature(row.model_no or "", values, row.order_date or "", row.dispatch_date or ""))
    return signatures


def _safe_json_obj(raw_str: str | None) -> dict[str, Any]:
    if not raw_str:
        return {}
    try:
        parsed = json.loads(raw_str)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def excel_record_dict(record: ExcelRecord) -> dict[str, Any]:
    payload = _safe_json_obj(record.payload_json)
    dates = _safe_json_obj(getattr(record, "dates_json", "{}"))
    if record.order_date and "Order Date" not in dates:
        dates["Order Date"] = record.order_date
    if record.dispatch_date and "Material Dispatch Date" not in dates:
        dates["Material Dispatch Date"] = record.dispatch_date

    # Backfill display fields from payload_json for legacy rows created before schema expansion.
    mapped_from_payload: dict[str, Any] = {}
    for k, v in payload.items():
        target = ALIAS_TO_FIELD.get(normalize_header(k))
        if target and target not in mapped_from_payload:
            mapped_from_payload[target] = v

    return {
        "id": record.id,
        "batch_id": getattr(record, "batch_id", "") or "",
        "source_file": record.source_file,
        "sheet": record.sheet,
        "excel_row": record.excel_row,
        "model_no": record.model_no or "",
        "design_name": getattr(record, "design_name", "") or _str_val(mapped_from_payload.get("design_name")),
        "category": getattr(record, "category", "") or _str_val(mapped_from_payload.get("category")),
        "maker": getattr(record, "maker", "") or _str_val(mapped_from_payload.get("maker")),
        "material": getattr(record, "material", "") or _str_val(mapped_from_payload.get("material")),
        "customer": getattr(record, "customer", "") or _str_val(mapped_from_payload.get("customer")),
        "qty": getattr(record, "qty", "") or _str_val(mapped_from_payload.get("qty")),
        "status": getattr(record, "status", "") or _str_val(mapped_from_payload.get("status")),
        "order_date": record.order_date or "",
        "dispatch_date": record.dispatch_date or "",
        "remarks": getattr(record, "remarks", "") or "",
        "dates": dates,
        "payload": payload,
        "created_at": record.created_at.isoformat() if record.created_at else None,
    }


def ingest_catalogue_xlsx(
    db: Session,
    xlsx_bytes: bytes,
    source_name: str = "workbook.xlsx",
    default_category: str = "",
    require_photos: bool = True,
    background_embed: bool = False,
) -> dict[str, Any]:
    parsed = parse_catalogue_xlsx(xlsx_bytes, source_name=source_name, require_photos=require_photos)
    created_models = 0
    updated_models = 0
    added_photos = 0
    skipped_duplicate_photos = 0
    errors: list[dict[str, str]] = []
    touched_model_ids: list[int] = []

    for item in parsed["models"]:
        model_no = item.model_no.strip()
        if not MODEL_NO_RE.match(model_no):
            errors.append({"model_no": model_no, "error": "Invalid model number"})
            continue

        model = db.query(Model).filter(Model.model_no == model_no).one_or_none()
        is_new = model is None
        if is_new:
            model = Model(
                model_no=model_no,
                name=item.name,
                category=default_category or item.category or "Catalogue",
                maker=item.maker,
                material=item.material,
                cost=item.cost,
                description=item.description,
                qr_id=generate_qr_id(db, None),
                model_date=date.today().isoformat(),
            )
            db.add(model)
            db.flush()
        else:
            changed = False
            if (not model.name or model.name == f"Model {model_no}") and item.name and item.name != f"Model {model_no}":
                model.name = item.name
                changed = True
            for attr in ("maker", "material", "description"):
                if not getattr(model, attr) and getattr(item, attr):
                    setattr(model, attr, getattr(item, attr))
                    changed = True
            if (not model.cost or model.cost == 0) and item.cost:
                model.cost = item.cost
                changed = True
            if changed:
                model.updated_at = datetime.now(timezone.utc)
                updated_models += 1

        existing_hashes = {
            row[0]
            for row in db.query(Photo.image_sha256)
            .filter(Photo.model_id == model.id, Photo.image_sha256 != "")
            .all()
        }
        max_sort = db.query(func.coalesce(func.max(Photo.sort_order), -1)).filter(Photo.model_id == model.id).scalar()
        next_sort = int(max_sort if max_sort is not None else -1) + 1
        new_for_model = 0
        for raw_bytes in item.photos:
            digest = hashlib.sha256(raw_bytes).hexdigest()
            if digest in existing_hashes:
                skipped_duplicate_photos += 1
                continue
            try:
                save_photo_bytes(
                    db,
                    model,
                    raw_bytes,
                    f"{model_no}.jpg",
                    sort_order=next_sort + new_for_model,
                    embed_now=False if background_embed else None,
                )
                existing_hashes.add(digest)
                added_photos += 1
                new_for_model += 1
            except Exception as exc:
                errors.append({"model_no": model_no, "error": str(exc)})

        if is_new:
            created_models += 1
            touched_model_ids.append(model.id)
        elif new_for_model > 0:
            updated_models += 1
            touched_model_ids.append(model.id)

    db.commit()
    if EMBED_ON_UPLOAD and touched_model_ids and background_embed:
        try:
            rag.enqueue_model_index(touched_model_ids, STORAGE_ROOT)
        except Exception:
            pass
    return {
        "source_file": source_name,
        "parsed_models": parsed["unique_models"],
        "created_models": created_models,
        "updated_models": updated_models,
        "added_photos": added_photos,
        "skipped_duplicate_photos": skipped_duplicate_photos,
        "skipped_no_photo": parsed["skipped_no_photo"],
        "background_embedding": bool(EMBED_ON_UPLOAD and background_embed and touched_model_ids),
        "storage": storage_info(STORAGE_ROOT),
        "errors": errors,
    }


@app.post("/api/catalogue/import-excel", dependencies=[Depends(require_perm("excel:import"))])
async def import_catalogue_excel(
    file: UploadFile = File(...),
    category: str = Form(""),
    require_photos: bool = Form(True),
    background_embed: bool = Form(True),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    data = _read_limited_bytes(await file.read(), MAX_EXCEL_BYTES, "Excel file")
    if not data:
        raise HTTPException(status_code=400, detail="Empty Excel file")
    try:
        return ingest_catalogue_xlsx(
            db,
            data,
            source_name=file.filename or "workbook.xlsx",
            default_category=category.strip(),
            require_photos=require_photos,
            background_embed=background_embed,
        )
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Could not import model workbook: {exc}") from exc


def _detect_header_row_index(preview_rows: list[tuple[Any, ...]]) -> int:
    """Return the 0-based index of the header row among preview_rows."""
    best_idx = 0
    best_hits = -1
    first_non_empty = 0
    saw_non_empty = False
    for idx, row in enumerate(preview_rows[:25]):
        non_empty = [c for c in row if c is not None and str(c).strip() != ""]
        if not non_empty:
            continue
        if not saw_non_empty:
            first_non_empty = idx
            saw_non_empty = True
        hits = sum(1 for c in non_empty if normalize_header(c) in ALIAS_TO_FIELD)
        if hits > best_hits or (hits == best_hits and hits > 0 and len(non_empty) > len([c for c in preview_rows[best_idx] if c is not None and str(c).strip() != ""])):
            best_hits = hits
            best_idx = idx
    return best_idx if best_hits > 0 else first_non_empty


def _parse_csv_rows(data: bytes) -> list[tuple[str, list[tuple[Any, ...]]]]:
    import csv

    text_data = data.decode("utf-8-sig", errors="replace")
    reader = csv.reader(io.StringIO(text_data))
    return [("Sheet1", [tuple(row) for row in reader])]


@app.post("/api/excel/import")
async def import_excel(
    request: Request,
    file: UploadFile = File(...),
    skip_duplicates: bool = Query(True),
    include_records: bool = Query(True),
    batch_id: str = Query(""),
    actor: User = Depends(require_perm("excel:import")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    from openpyxl import load_workbook

    data = _read_limited_bytes(await file.read(), MAX_EXCEL_BYTES, "Excel file")
    if not data:
        raise HTTPException(status_code=400, detail="Empty Excel file")

    filename = file.filename or "workbook.xlsx"
    lower_name = filename.lower()
    sheets_data: list[tuple[str, list[tuple[Any, ...]]]] = []
    if lower_name.endswith(".csv"):
        sheets_data = _parse_csv_rows(data)
    else:
        try:
            workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not read Excel workbook: {exc}") from exc
        for worksheet in workbook.worksheets:
            if not hasattr(worksheet, "iter_rows"):
                continue
            sheets_data.append((worksheet.title, list(worksheet.iter_rows(values_only=True))))

    active_batch_id = batch_id.strip() or f"batch-{uuid.uuid4().hex[:12]}"
    catalogue_model_nos = {row[0].lower() for row in db.query(Model.model_no).all()}
    signature_cache: dict[str, set[tuple[str, ...]]] = {}
    inserted: list[ExcelRecord] = []
    duplicate_rows = 0
    unmatched_rows = 0
    empty_rows = 0
    sheet_summaries: list[dict[str, Any]] = []

    for sheet_title, all_rows in sheets_data:
        if not all_rows:
            sheet_summaries.append({"sheet": sheet_title, "inserted": 0, "skipped": 0})
            continue
        header_idx = _detect_header_row_index(all_rows)
        header_values = all_rows[header_idx] if header_idx < len(all_rows) else ()
        headers = [str(h).strip() if h is not None else "" for h in header_values]
        # Trim trailing empty header cells if data rows are shorter
        while headers and not headers[-1]:
            headers.pop()
        if not headers:
            sheet_summaries.append({"sheet": sheet_title, "inserted": 0, "skipped": 0})
            continue

        fields = [ALIAS_TO_FIELD.get(normalize_header(header), "") for header in headers]
        sheet_inserted = 0
        sheet_skipped = 0

        for excel_row, values in enumerate(all_rows[header_idx + 1 :], start=header_idx + 2):
            if values is None or all(v is None or str(v).strip() == "" for v in values):
                empty_rows += 1
                continue
            raw: dict[str, Any] = {}
            dates_map: dict[str, str] = {}
            mapped: dict[str, Any] = {}
            col_count = max(len(headers), len(values))
            for i in range(col_count):
                val = values[i] if i < len(values) else None
                col_name = headers[i] if i < len(headers) and headers[i] else f"Column {i + 1}"
                if col_name in raw:
                    col_name = f"{col_name} ({i + 1})"
                if i < len(headers) or (val is not None and str(val).strip() != ""):
                    raw[col_name] = serializable(val)
                    iso = normalize_date(val)
                    if iso:
                        dates_map[col_name] = iso
                if i < len(fields) and fields[i] and fields[i] not in mapped:
                    mapped[fields[i]] = val

            model_no = _str_val(mapped.get("model_no"))
            order_date = normalize_date(mapped.get("order_date"))
            dispatch_date = normalize_date(mapped.get("dispatch_date"))
            signature = record_signature(model_no, mapped, order_date, dispatch_date)
            if model_no not in signature_cache:
                signature_cache[model_no] = existing_signatures(db, model_no)
            if skip_duplicates and (model_no or order_date or mapped.get("qty")) and signature in signature_cache[model_no]:
                duplicate_rows += 1
                sheet_skipped += 1
                continue

            record = ExcelRecord(
                batch_id=active_batch_id,
                source_file=filename,
                sheet=sheet_title,
                excel_row=excel_row,
                model_no=model_no,
                design_name=_str_val(mapped.get("design_name")),
                category=_str_val(mapped.get("category")),
                maker=_str_val(mapped.get("maker")),
                material=_str_val(mapped.get("material")),
                customer=_str_val(mapped.get("customer")),
                qty=_str_val(mapped.get("qty")),
                status=_str_val(mapped.get("status")),
                order_date=order_date,
                dispatch_date=dispatch_date,
                dates_json=json.dumps(dates_map, ensure_ascii=False),
                payload_json=json.dumps(raw, ensure_ascii=False, default=str),
            )
            db.add(record)
            inserted.append(record)
            signature_cache[model_no].add(signature)
            sheet_inserted += 1
            if model_no and model_no.lower() not in catalogue_model_nos:
                unmatched_rows += 1
        sheet_summaries.append({"sheet": sheet_title, "inserted": sheet_inserted, "skipped": sheet_skipped})

    write_audit_log(
        db,
        actor,
        "Excel imported",
        f"{filename} · {len(inserted)} row(s) inserted",
        request.client.host if request.client else "",
    )
    db.commit()
    preview_records: list[dict[str, Any]] = []
    if include_records:
        for record in inserted[:500]:
            db.refresh(record)
            preview_records.append(excel_record_dict(record))
    return {
        "batch_id": active_batch_id,
        "source_file": filename,
        "inserted": len(inserted),
        "duplicate_rows": duplicate_rows,
        "unmatched_rows": unmatched_rows,
        "empty_rows": empty_rows,
        "sheets": sheet_summaries,
        "records": preview_records,
    }


@app.post("/api/excel/records/bulk", dependencies=[Depends(require_perm("excel:import"))])
def import_excel_records_bulk(
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    rows = payload.get("records")
    if not isinstance(rows, list):
        raise HTTPException(status_code=422, detail="records must be a list")

    source_file = str(payload.get("source_file") or "workbook.xlsx").strip() or "workbook.xlsx"
    active_batch_id = str(payload.get("batch_id") or "").strip() or f"batch-{uuid.uuid4().hex[:12]}"
    skip_duplicates = bool(payload.get("skip_duplicates", True))

    catalogue_model_nos = {row[0].lower() for row in db.query(Model.model_no).all()}
    signature_cache: dict[str, set[tuple[str, ...]]] = {}
    inserted_count = 0
    duplicate_rows = 0
    unmatched_rows = 0

    for idx, item in enumerate(rows, start=1):
        if not isinstance(item, dict):
            continue
        raw = item.get("raw") if isinstance(item.get("raw"), dict) else {}
        dates_map = item.get("dates") if isinstance(item.get("dates"), dict) else {}
        model_no = _str_val(item.get("modelNo") if "modelNo" in item else item.get("model_no"))
        design_name = _str_val(item.get("designName") if "designName" in item else item.get("design_name"))
        category = _str_val(item.get("category"))
        maker = _str_val(item.get("maker"))
        material = _str_val(item.get("material"))
        customer = _str_val(item.get("customer"))
        qty = _str_val(item.get("qty"))
        status = _str_val(item.get("status"))
        order_date = normalize_date(item.get("orderDate") if "orderDate" in item else item.get("order_date"))
        dispatch_date = normalize_date(item.get("dispatchDate") if "dispatchDate" in item else item.get("dispatch_date"))

        mapped_sig = {"model_no": model_no, "qty": qty, "customer": customer}
        signature = record_signature(model_no, mapped_sig, order_date, dispatch_date)
        if model_no not in signature_cache:
            signature_cache[model_no] = existing_signatures(db, model_no)
        if skip_duplicates and (model_no or order_date or qty) and signature in signature_cache[model_no]:
            duplicate_rows += 1
            continue

        record = ExcelRecord(
            batch_id=active_batch_id,
            source_file=str(item.get("sourceFile") or item.get("source_file") or source_file),
            sheet=str(item.get("sheet") or "Sheet1"),
            excel_row=int(item.get("row") or item.get("excel_row") or idx),
            model_no=model_no,
            design_name=design_name,
            category=category,
            maker=maker,
            material=material,
            customer=customer,
            qty=qty,
            status=status,
            order_date=order_date,
            dispatch_date=dispatch_date,
            dates_json=json.dumps({str(k): str(v) for k, v in dates_map.items() if v}, ensure_ascii=False),
            payload_json=json.dumps(raw, ensure_ascii=False, default=str),
        )
        db.add(record)
        signature_cache[model_no].add(signature)
        inserted_count += 1
        if model_no and model_no.lower() not in catalogue_model_nos:
            unmatched_rows += 1

    db.commit()
    return {
        "batch_id": active_batch_id,
        "source_file": source_file,
        "inserted": inserted_count,
        "duplicate_rows": duplicate_rows,
        "unmatched_rows": unmatched_rows,
    }


def _record_date_for_field(record: ExcelRecord, date_field: str) -> str:
    norm = date_field.strip()
    if norm in {"order_date", "Order Date"}:
        return record.order_date or ""
    if norm in {"dispatch_date", "Material Dispatch Date"}:
        return record.dispatch_date or ""
    dates = _safe_json_obj(getattr(record, "dates_json", "{}"))
    val = dates.get(norm)
    if val:
        return str(val)
    # Also check raw payload if dates_json was empty on legacy rows
    payload = _safe_json_obj(record.payload_json)
    if norm in payload:
        return normalize_date(payload[norm])
    return ""


def query_excel_records(
    db: Session,
    q: str | None,
    model_no: str | None,
    date_field: str,
    from_date: str | None,
    to_date: str | None,
    exact: bool,
    source_file: str | None = None,
    sheet: str | None = None,
    customer: str | None = None,
    status: str | None = None,
    category: str | None = None,
    batch_id: str | None = None,
) -> list[ExcelRecord]:
    query = db.query(ExcelRecord)
    if q:
        pattern = f"%{q.strip()}%"
        remark_rec_ids = [int(x) for x in entity_ids_matching_remark(db, "excel_record", q) if x.isdigit()]
        conds = [
            ExcelRecord.payload_json.ilike(pattern),
            ExcelRecord.model_no.ilike(pattern),
            ExcelRecord.design_name.ilike(pattern),
            ExcelRecord.customer.ilike(pattern),
            ExcelRecord.material.ilike(pattern),
            ExcelRecord.maker.ilike(pattern),
            ExcelRecord.status.ilike(pattern),
            ExcelRecord.remarks.ilike(pattern),
            ExcelRecord.source_file.ilike(pattern),
            ExcelRecord.sheet.ilike(pattern),
        ]
        if remark_rec_ids:
            conds.append(ExcelRecord.id.in_(remark_rec_ids))
        query = query.filter(or_(*conds))
    if model_no:
        query = query.filter(ExcelRecord.model_no.ilike(f"%{model_no.strip()}%"))
    if source_file:
        query = query.filter(ExcelRecord.source_file == source_file.strip())
    if sheet:
        query = query.filter(ExcelRecord.sheet == sheet.strip())
    if customer:
        query = query.filter(ExcelRecord.customer == customer.strip())
    if status:
        query = query.filter(ExcelRecord.status == status.strip())
    if category:
        query = query.filter(ExcelRecord.category == category.strip())
    if batch_id:
        query = query.filter(ExcelRecord.batch_id == batch_id.strip())

    norm_field = (date_field or "order_date").strip()
    is_builtin_date = norm_field in {"order_date", "Order Date", "dispatch_date", "Material Dispatch Date"}
    if is_builtin_date:
        column = ExcelRecord.order_date if norm_field in {"order_date", "Order Date"} else ExcelRecord.dispatch_date
        if exact and from_date:
            query = query.filter(column == from_date)
        else:
            if from_date:
                query = query.filter(column >= from_date)
            if to_date:
                query = query.filter(column <= to_date)
        return query.order_by(column.desc(), ExcelRecord.id.desc()).all()

    rows = query.order_by(ExcelRecord.id.desc()).all()
    if not (from_date or to_date):
        return rows
    matched: list[ExcelRecord] = []
    for record in rows:
        val = _record_date_for_field(record, norm_field)
        if exact and from_date:
            if val == from_date:
                matched.append(record)
        else:
            if from_date and (not val or val < from_date):
                continue
            if to_date and (not val or val > to_date):
                continue
            matched.append(record)
    return matched


@app.get("/api/excel/records", dependencies=api_security)
def list_excel_records(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    source_file: str | None = Query(None),
    sheet: str | None = Query(None),
    customer: str | None = Query(None),
    status: str | None = Query(None),
    category: str | None = Query(None),
    batch_id: str | None = Query(None),
    field: str = Query("order_date", alias="field"),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    exact: bool = Query(False),
    include_facets: bool = Query(True),
    limit: int = Query(500, ge=1, le=5000),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    rows = query_excel_records(
        db,
        q,
        model_no,
        field,
        from_date,
        to_date,
        exact,
        source_file=source_file,
        sheet=sheet,
        customer=customer,
        status=status,
        category=category,
        batch_id=batch_id,
    )
    matched_qty = 0.0
    for r in rows:
        try:
            q_str = getattr(r, "qty", "") or ""
            if not q_str:
                payload = _safe_json_obj(r.payload_json)
                for k, v in payload.items():
                    if ALIAS_TO_FIELD.get(normalize_header(k)) == "qty":
                        q_str = str(v or "")
                        break
            if q_str:
                matched_qty += float(q_str)
        except Exception:
            pass

    resp: dict[str, Any] = {
        "items": [excel_record_dict(record) for record in rows[offset : offset + limit]],
        "total": len(rows),
        "matched_qty": int(matched_qty) if matched_qty.is_integer() else round(matched_qty, 2),
        "limit": limit,
        "offset": offset,
    }
    if include_facets:
        total_all = int(db.query(func.count(ExcelRecord.id)).scalar() or 0)
        catalogue_nos = {row[0].lower() for row in db.query(Model.model_no).all() if row[0]}
        source_files = sorted({r[0] for r in db.query(func.distinct(ExcelRecord.source_file)).all() if r[0]})
        sheets = sorted({r[0] for r in db.query(func.distinct(ExcelRecord.sheet)).all() if r[0]})
        customers = sorted({r[0] for r in db.query(func.distinct(ExcelRecord.customer)).all() if r[0]})
        statuses = sorted({r[0] for r in db.query(func.distinct(ExcelRecord.status)).all() if r[0]})
        categories = sorted({r[0] for r in db.query(func.distinct(ExcelRecord.category)).all() if r[0]})
        date_fields: set[str] = set()
        if db.query(ExcelRecord.id).filter(ExcelRecord.order_date != "").first():
            date_fields.add("Order Date")
        if db.query(ExcelRecord.id).filter(ExcelRecord.dispatch_date != "").first():
            date_fields.add("Material Dispatch Date")
        # Scan only lightweight model_no + dates_json columns instead of full payload_json blobs
        light_rows = db.query(ExcelRecord.model_no, ExcelRecord.dates_json).all()
        unmatched_all = 0
        for mno, djson in light_rows:
            if mno and mno.lower() not in catalogue_nos:
                unmatched_all += 1
            if djson and djson != "{}":
                for df in _safe_json_obj(djson).keys():
                    date_fields.add(df)
        resp["total_all"] = total_all
        resp["unmatched_count"] = unmatched_all
        resp["facets"] = {
            "source_files": source_files,
            "sheets": sheets,
            "customers": customers,
            "statuses": statuses,
            "categories": categories,
            "date_fields": sorted(date_fields),
        }
    return resp


@app.get("/api/excel/batches", dependencies=api_security)
def list_excel_batches(db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = (
        db.query(
            ExcelRecord.batch_id,
            ExcelRecord.source_file,
            ExcelRecord.sheet,
            ExcelRecord.order_date,
            ExcelRecord.created_at,
        )
        .order_by(ExcelRecord.id.desc())
        .all()
    )
    grouped: dict[str, dict[str, Any]] = {}
    for batch_id_val, source_file_val, sheet_val, order_date_val, created_at_val in rows:
        key = batch_id_val or f"file:{source_file_val}"
        entry = grouped.get(key)
        if entry is None:
            entry = {
                "batch_id": key,
                "source_file": source_file_val,
                "row_count": 0,
                "sheets": set(),
                "min_order_date": "",
                "max_order_date": "",
                "created_at": created_at_val.isoformat() if created_at_val else None,
            }
            grouped[key] = entry
        entry["row_count"] += 1
        if sheet_val:
            entry["sheets"].add(sheet_val)
        if order_date_val:
            if not entry["min_order_date"] or order_date_val < entry["min_order_date"]:
                entry["min_order_date"] = order_date_val
            if not entry["max_order_date"] or order_date_val > entry["max_order_date"]:
                entry["max_order_date"] = order_date_val

    items = [
        {
            **v,
            "sheets": sorted(v["sheets"]),
        }
        for v in grouped.values()
    ]
    return {"items": items, "total_records": len(rows)}


@app.patch("/api/excel/records/{record_id}")
def update_excel_record(
    record_id: int,
    payload: dict[str, Any] = Body(...),
    actor: User = Depends(require_perm("excel:import")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    rec = db.query(ExcelRecord).filter(ExcelRecord.id == record_id).one_or_none()
    if rec is None:
        raise HTTPException(status_code=404, detail="Record not found")
    if "remarks" in payload and payload["remarks"] is not None:
        new_rem = str(payload["remarks"]).strip()
        old_rem = (getattr(rec, "remarks", "") or "").strip()
        rec.remarks = new_rem
        if new_rem and new_rem != old_rem:
            record_remark_note(db, "excel_record", rec.id, new_rem, actor, remark_type="update", entity_label=f"{rec.source_file} · row {rec.excel_row}")
    if "payload" in payload and isinstance(payload["payload"], dict):
        cur = _safe_json_obj(rec.payload_json)
        cur.update(payload["payload"])
        rec.payload_json = json.dumps(cur, ensure_ascii=False, default=str)
    db.commit()
    db.refresh(rec)
    return {"record": excel_record_dict(rec)}


@app.delete("/api/excel/batches/{batch_id}")
def delete_excel_batch(
    batch_id: str,
    request: Request,
    actor: User = Depends(require_perm("excel:import")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if batch_id.startswith("file:"):
        target_file = batch_id[5:]
        rows = db.query(ExcelRecord).filter(ExcelRecord.source_file == target_file).all()
    else:
        rows = db.query(ExcelRecord).filter(ExcelRecord.batch_id == batch_id).all()
    if not rows:
        raise HTTPException(status_code=404, detail="Batch not found")
    recs_snap = [
        {
            "batch_id": r.batch_id or "",
            "source_file": r.source_file,
            "sheet": r.sheet,
            "excel_row": r.excel_row,
            "model_no": r.model_no or "",
            "design_name": getattr(r, "design_name", "") or "",
            "category": getattr(r, "category", "") or "",
            "maker": getattr(r, "maker", "") or "",
            "material": getattr(r, "material", "") or "",
            "customer": getattr(r, "customer", "") or "",
            "qty": getattr(r, "qty", "") or "",
            "status": getattr(r, "status", "") or "",
            "order_date": r.order_date or "",
            "dispatch_date": r.dispatch_date or "",
            "dates_json": getattr(r, "dates_json", "{}") or "{}",
            "remarks": getattr(r, "remarks", "") or "",
            "payload_json": r.payload_json or "{}",
        }
        for r in rows
    ]
    bin_item = move_to_recycle_bin(
        db,
        item_type="excel_batch",
        original_id=batch_id,
        item_name=f"{rows[0].source_file} ({len(rows)} row(s))",
        section="Excel Manager",
        original_location="Uploaded Workbooks",
        snapshot={"batch_id": batch_id, "records": recs_snap},
        actor=actor,
    )
    ids = [r.id for r in rows]
    deleted = db.query(ExcelRecord).filter(ExcelRecord.id.in_(ids)).delete(synchronize_session=False)
    write_audit_log(
        db,
        actor,
        "Excel batch moved to Recycle Bin",
        f"{batch_id} · {deleted} row(s)",
        request.client.host if request.client else "",
    )
    db.commit()
    return {"deleted": deleted, "batch_id": batch_id, "recycle_bin_id": bin_item.id}


@app.delete("/api/excel/records/{record_id}")
def delete_excel_record(
    record_id: int,
    request: Request,
    actor: User = Depends(require_perm("excel:import")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    r = db.query(ExcelRecord).filter(ExcelRecord.id == record_id).one_or_none()
    if r is None:
        raise HTTPException(status_code=404, detail="Record not found")
    bin_item = move_to_recycle_bin(
        db,
        item_type="excel_record",
        original_id=str(r.id),
        item_name=f"{r.model_no or 'Row ' + str(r.excel_row)} · {r.source_file}",
        section="Excel Manager",
        original_location=f"{r.source_file} / {r.sheet}",
        snapshot={
            "record": {
                "batch_id": r.batch_id or "",
                "source_file": r.source_file,
                "sheet": r.sheet,
                "excel_row": r.excel_row,
                "model_no": r.model_no or "",
                "design_name": getattr(r, "design_name", "") or "",
                "category": getattr(r, "category", "") or "",
                "maker": getattr(r, "maker", "") or "",
                "material": getattr(r, "material", "") or "",
                "customer": getattr(r, "customer", "") or "",
                "qty": getattr(r, "qty", "") or "",
                "status": getattr(r, "status", "") or "",
                "order_date": r.order_date or "",
                "dispatch_date": r.dispatch_date or "",
                "dates_json": getattr(r, "dates_json", "{}") or "{}",
                "remarks": getattr(r, "remarks", "") or "",
                "payload_json": r.payload_json or "{}",
            }
        },
        actor=actor,
    )
    db.delete(r)
    write_audit_log(db, actor, "Excel record moved to Recycle Bin", f"#{record_id} · {r.source_file}", request.client.host if request.client else "")
    db.commit()
    return {"deleted": record_id, "recycle_bin_id": bin_item.id}


@app.get("/api/excel/export", dependencies=[Depends(require_perm("reports:export"))])
def export_excel_records(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    source_file: str | None = Query(None),
    sheet: str | None = Query(None),
    customer: str | None = Query(None),
    status: str | None = Query(None),
    category: str | None = Query(None),
    batch_id: str | None = Query(None),
    field: str = Query("order_date", alias="field"),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    exact: bool = Query(False),
    include_images: bool = Query(True),
    db: Session = Depends(get_db),
) -> Response:
    rows = query_excel_records(
        db,
        q,
        model_no,
        field,
        from_date,
        to_date,
        exact,
        source_file=source_file,
        sheet=sheet,
        customer=customer,
        status=status,
        category=category,
        batch_id=batch_id,
    )
    enriched = [excel_record_dict(r) for r in rows]
    remarks_map = get_remarks_map(db, "excel_record", [r["id"] for r in enriched])

    # Lookup matching model photos by model_no
    mnos_lower = list({(r.get("model_no") or "").strip().lower() for r in enriched if (r.get("model_no") or "").strip()})
    photos_by_mno: dict[str, list[Photo]] = {}
    if include_images and mnos_lower:
        matched_models = db.query(Model).filter(func.lower(Model.model_no).in_(mnos_lower)).all()
        grouped = photos_for_models(db, matched_models)
        for m in matched_models:
            photos_by_mno[m.model_no.lower()] = grouped.get(m.id, [])
    max_photos = max((len(photos_by_mno.get((r.get("model_no") or "").strip().lower(), [])) for r in enriched), default=0) if include_images else 0
    if include_images and max_photos == 0 and mnos_lower:
        max_photos = 1

    base_headers = [
        "Source Workbook",
        "Worksheet",
        "Excel Row",
        "Model No",
        "Design Name",
        "Category",
        "Maker",
        "Material",
        "Customer",
        "Qty",
        "Order Date",
        "Material Dispatch Date",
        "Status",
        "Remarks",
        "Remarks History",
    ]
    base_norm = {normalize_header(h) for h in base_headers}
    extra_headers: list[str] = []
    seen_extra: set[str] = set()
    for rec in enriched:
        for key in (rec.get("payload") or {}).keys():
            if key in seen_extra or normalize_header(key) in base_norm:
                continue
            seen_extra.add(key)
            extra_headers.append(key)

    columns: list[dict[str, Any]] = []
    if include_images and max_photos > 0:
        for i in range(1, max_photos + 1):
            columns.append({"key": f"__img_{i}", "label": "Model Image" if max_photos == 1 else f"Model Image {i}", "type": "image"})
    columns.extend(
        [
            {"key": "source_file", "label": "Source Workbook", "type": "text"},
            {"key": "sheet", "label": "Worksheet", "type": "text"},
            {"key": "excel_row", "label": "Excel Row", "type": "number"},
            {"key": "model_no", "label": "Model No", "type": "text"},
            {"key": "design_name", "label": "Design Name", "type": "text"},
            {"key": "category", "label": "Category", "type": "text"},
            {"key": "maker", "label": "Maker", "type": "text"},
            {"key": "material", "label": "Material", "type": "text"},
            {"key": "customer", "label": "Customer", "type": "text"},
            {"key": "qty", "label": "Qty", "type": "text"},
            {"key": "order_date", "label": "Order Date", "type": "date"},
            {"key": "dispatch_date", "label": "Material Dispatch Date", "type": "date"},
            {"key": "status", "label": "Status", "type": "text"},
            {"key": "remarks", "label": "Remarks", "type": "multiline"},
            {"key": "remarks_history", "label": "Remarks History", "type": "multiline"},
            *[{"key": f"__ext_{h}", "label": h, "type": "text"} for h in extra_headers],
        ]
    )

    export_rows: list[dict[str, Any]] = []
    for rec in enriched:
        payload = rec.get("payload") or {}
        row_obj: dict[str, Any] = {
            "source_file": rec["source_file"],
            "sheet": rec["sheet"],
            "excel_row": rec["excel_row"],
            "model_no": rec["model_no"],
            "design_name": rec["design_name"],
            "category": rec["category"],
            "maker": rec["maker"],
            "material": rec["material"],
            "customer": rec["customer"],
            "qty": rec["qty"],
            "order_date": rec["order_date"],
            "dispatch_date": rec["dispatch_date"],
            "status": rec["status"],
            "remarks": rec.get("remarks", ""),
            "remarks_history": format_remarks_history_lines(remarks_map.get(str(rec["id"]), [])),
        }
        for h in extra_headers:
            row_obj[f"__ext_{h}"] = payload.get(h, "")
        if include_images and max_photos > 0:
            phs = photos_by_mno.get((rec.get("model_no") or "").strip().lower(), [])
            for i in range(1, max_photos + 1):
                row_obj[f"__img_{i}"] = (phs[i - 1].thumb_path or phs[i - 1].storage_path) if i <= len(phs) else ""
        export_rows.append(row_obj)

    xlsx_bytes = build_workbook_bytes("Excel Records", columns, export_rows, STORAGE_ROOT, thumb_px=80)
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=yindu-excel-records.xlsx"},
    )


@app.post("/api/excel/export-similarity", dependencies=[Depends(require_perm("reports:export"))])
def export_similarity_excel(
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
) -> Response:
    raw_items = payload.get("items") or []
    mnos = [str(it.get("model_no") or "").strip().lower() for it in raw_items if isinstance(it, dict) and it.get("model_no")]
    models_by_lower: dict[str, Model] = {}
    photos_by_mid: dict[int, list[Photo]] = {}
    if mnos:
        ms = db.query(Model).filter(func.lower(Model.model_no).in_(list(set(mnos)))).all()
        photos_by_mid = photos_for_models(db, ms)
        for m in ms:
            models_by_lower[m.model_no.lower()] = m
    max_photos = max((len(photos_by_mid.get(models_by_lower[m].id, [])) for m in models_by_lower), default=1) or 1
    columns: list[dict[str, Any]] = [{"key": "rank", "label": "Rank", "type": "number", "width": 8}]
    for i in range(1, max_photos + 1):
        columns.append({"key": f"__img_{i}", "label": "Image" if max_photos == 1 else f"Image {i}", "type": "image"})
    columns.extend(
        [
            {"key": "model_no", "label": "Model No", "type": "text"},
            {"key": "name", "label": "Design Name", "type": "text"},
            {"key": "category", "label": "Category", "type": "text"},
            {"key": "maker", "label": "Maker", "type": "text"},
            {"key": "cost", "label": "Cost", "type": "currency"},
            {"key": "match_pct", "label": "Match %", "type": "number"},
            {"key": "match_reason", "label": "AI Match Reason", "type": "multiline"},
            {"key": "remarks", "label": "Remarks", "type": "multiline"},
        ]
    )
    export_rows: list[dict[str, Any]] = []
    for idx, it in enumerate(raw_items, start=1):
        if not isinstance(it, dict):
            continue
        mno_l = str(it.get("model_no") or "").strip().lower()
        m = models_by_lower.get(mno_l)
        phs = photos_by_mid.get(m.id, []) if m else []
        row_obj: dict[str, Any] = {
            "rank": it.get("rank") or idx,
            "model_no": m.model_no if m else str(it.get("model_no") or ""),
            "name": it.get("name") or (m.name if m else ""),
            "category": it.get("category") or (m.category if m else ""),
            "maker": it.get("maker") or (m.maker if m else ""),
            "cost": it.get("cost") if it.get("cost") is not None else (float(m.cost or 0) if m else 0),
            "match_pct": it.get("match_pct") or 0,
            "match_reason": it.get("match_reason") or "",
            "remarks": getattr(m, "remarks", "") if m else "",
        }
        for i in range(1, max_photos + 1):
            row_obj[f"__img_{i}"] = (phs[i - 1].thumb_path or phs[i - 1].storage_path) if i <= len(phs) else ""
        export_rows.append(row_obj)
    xlsx_bytes = build_workbook_bytes("AI Similarity Results", columns, export_rows, STORAGE_ROOT, thumb_px=84)
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=yindu-similarity-results.xlsx"},
    )
