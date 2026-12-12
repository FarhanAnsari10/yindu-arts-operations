from __future__ import annotations

import io
import json
import os
import re
import secrets
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime
from pathlib import Path
from typing import Any

from fastapi import Body, Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError
from sqlalchemy import or_
from sqlalchemy.orm import Session

try:
    import qrcode
except Exception:  # QR dependency is optional for API-only deployments.
    qrcode = None  # type: ignore[assignment]

from . import ai
from .db import IS_POSTGRES, VECTOR_DIM, ExcelRecord, Model, Photo, Vector, get_db, init_db

_RAW_STORAGE = os.getenv("STORAGE_DIR", "storage")
STORAGE_ROOT = Path(_RAW_STORAGE).expanduser()
if not STORAGE_ROOT.is_absolute():
    STORAGE_ROOT = (Path(__file__).resolve().parents[1] / STORAGE_ROOT).resolve()

APP_URL = os.getenv("APP_URL", "http://127.0.0.1:5173").rstrip("/")
API_KEY = os.getenv("API_KEY", "")
EMBED_ON_UPLOAD = os.getenv("EMBED_ON_UPLOAD", "true").lower() not in {"0", "false", "no", "off"}
MODEL_NO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
QR_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")

STORAGE_ROOT.mkdir(parents=True, exist_ok=True)
(STORAGE_ROOT / "photos").mkdir(parents=True, exist_ok=True)


def verify_api_key(request: Request) -> None:
    """Optional shared-secret guard for internal deployments.

    Set API_KEY to require X-API-Key (or Authorization: Bearer <key>) on /api routes.
    Leave it unset only for local development on a trusted machine/network.
    """
    if not API_KEY:
        return
    supplied = request.headers.get("x-api-key", "")
    if not supplied:
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            supplied = auth[7:].strip()
    if not secrets.compare_digest(supplied, API_KEY):
        raise HTTPException(status_code=401, detail="Missing or invalid API key")


api_security = [Depends(verify_api_key)]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    STORAGE_ROOT.mkdir(parents=True, exist_ok=True)
    (STORAGE_ROOT / "photos").mkdir(parents=True, exist_ok=True)
    init_db()
    yield


app = FastAPI(
    title="Yindu Arts Ygr ERP API",
    version="1.0.0",
    lifespan=lifespan,
    description="Model catalogue, QR lookup, DINOv2 image similarity, and Excel records for Yindu Arts Ygr.",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/storage", StaticFiles(directory=str(STORAGE_ROOT)), name="storage")


def qr_payload(model: Model) -> str:
    return f"YINDUARTS|{model.qr_id}|{model.model_no}|{APP_URL}/#/model/{model.model_no}"


def safe_segment(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", value or "").strip("-._")
    return cleaned or "model"


def storage_url(path: str) -> str:
    return "/storage/" + (path or "").lstrip("/")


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
    return result


def model_dict(model: Model, photos: list[Photo] | None = None) -> dict[str, Any]:
    return {
        "id": model.id,
        "model_no": model.model_no,
        "name": model.name,
        "category": model.category or "",
        "maker": model.maker or "",
        "material": model.material or "",
        "cost": model.cost or 0,
        "description": model.description or "",
        "qr_id": model.qr_id,
        "qr_payload": qr_payload(model),
        "created_at": model.created_at.isoformat() if model.created_at else None,
        "photos": [photo_dict(photo, model) for photo in (photos or [])],
    }


def get_model_or_404(db: Session, model_no: str) -> Model:
    model = db.query(Model).filter(Model.model_no == model_no).one_or_none()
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
        .order_by(Photo.id.asc())
        .all()
    )
    for row in rows:
        grouped.setdefault(row.model_id, []).append(row)
    return grouped


def delete_photo_files(photo: Photo) -> None:
    for rel_path in (photo.storage_path, photo.thumb_path):
        if rel_path:
            try:
                (STORAGE_ROOT / rel_path).unlink(missing_ok=True)
            except Exception:
                pass


def embed_photo(photo: Photo) -> dict[str, Any]:
    path = STORAGE_ROOT / photo.storage_path
    with Image.open(path) as image:
        result = ai.embed_image(image.convert("RGB"))
    vector = result["vector"]
    photo.embedding_json = json.dumps(vector)
    photo.embedding_engine = result["engine"]
    if IS_POSTGRES and Vector is not None and hasattr(photo, "embedding") and len(vector) == VECTOR_DIM:
        photo.embedding = vector
    return result


async def save_photo(db: Session, model: Model, upload: UploadFile) -> Photo:
    data = await upload.read()
    if not data:
        raise HTTPException(status_code=400, detail=f"Empty upload: {upload.filename or 'photo'}")

    ext_by_format = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "GIF": ".gif"}
    try:
        with Image.open(io.BytesIO(data)) as image:
            image.load()
            image_format = image.format or "JPEG"
            thumb_source = image.convert("RGB")
            thumb_source.thumbnail((480, 480), Image.LANCZOS)
            thumb_bytes_io = io.BytesIO()
            thumb_source.save(thumb_bytes_io, format="JPEG", quality=82, optimize=True)
            thumb_data = thumb_bytes_io.getvalue()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Unsupported or corrupt image: {upload.filename or 'photo'}") from exc

    folder = STORAGE_ROOT / "photos" / safe_segment(model.model_no)
    folder.mkdir(parents=True, exist_ok=True)
    stem = uuid.uuid4().hex
    filename = f"{stem}{ext_by_format.get(image_format, '.jpg')}"
    thumb_filename = f"{stem}_thumb.jpg"
    original_path = folder / filename
    thumb_path = folder / thumb_filename
    original_path.write_bytes(data)
    thumb_path.write_bytes(thumb_data)

    rel_original = Path("photos") / safe_segment(model.model_no) / filename
    rel_thumb = Path("photos") / safe_segment(model.model_no) / thumb_filename
    photo = Photo(
        model_id=model.id,
        storage_path=rel_original.as_posix(),
        thumb_path=rel_thumb.as_posix(),
    )
    try:
        db.add(photo)
        db.flush()
        if EMBED_ON_UPLOAD:
            embed_photo(photo)
        return photo
    except Exception:
        delete_photo_files(photo)
        raise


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


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "database": "postgresql+pgvector" if IS_POSTGRES else "sqlite",
        "storage_dir": str(STORAGE_ROOT),
        "ai": ai.engine_info(),
    }


@app.post("/api/models", status_code=201, dependencies=api_security)
async def create_model(
    model_no: str = Form(...),
    name: str = Form(...),
    category: str = Form(""),
    maker: str = Form(""),
    material: str = Form(""),
    cost: float = Form(0),
    description: str = Form(""),
    qr_id: str | None = Form(None),
    photos: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model_no = model_no.strip()
    if not MODEL_NO_RE.match(model_no):
        raise HTTPException(status_code=422, detail="Invalid model_no")
    if not photos:
        raise HTTPException(status_code=422, detail="At least one photo is required")
    if db.query(Model.id).filter(Model.model_no == model_no).first():
        raise HTTPException(status_code=409, detail="Model number already exists")

    qr_value = generate_qr_id(db, qr_id)
    model = Model(
        model_no=model_no,
        name=name.strip(),
        category=category.strip(),
        maker=maker.strip(),
        material=material.strip(),
        cost=cost,
        description=description.strip(),
        qr_id=qr_value,
    )
    saved: list[Photo] = []
    try:
        db.add(model)
        db.flush()
        for upload in photos:
            saved.append(await save_photo(db, model, upload))
        db.commit()
        db.refresh(model)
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

    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.id.asc()).all()
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model)}


@app.get("/api/models", dependencies=api_security)
def list_models(
    q: str | None = Query(None),
    category: str | None = Query(None),
    maker: str | None = Query(None),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    query = db.query(Model)
    if q:
        pattern = f"%{q.strip()}%"
        query = query.filter(
            or_(
                Model.model_no.ilike(pattern),
                Model.name.ilike(pattern),
                Model.category.ilike(pattern),
                Model.maker.ilike(pattern),
                Model.material.ilike(pattern),
                Model.description.ilike(pattern),
                Model.qr_id.ilike(pattern),
            )
        )
    if category:
        query = query.filter(Model.category.ilike(f"%{category.strip()}%"))
    if maker:
        query = query.filter(Model.maker.ilike(f"%{maker.strip()}%"))
    total = query.count()
    models = query.order_by(Model.model_no.asc()).offset(offset).limit(limit).all()
    grouped = photos_for_models(db, models)
    return {
        "items": [model_dict(model, grouped.get(model.id, [])) for model in models],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@app.get("/api/models/{model_no}", dependencies=api_security)
def get_model(model_no: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.id.asc()).all()
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model)}


@app.post("/api/models/{model_no}/photos", status_code=201, dependencies=api_security)
async def add_model_photos(
    model_no: str,
    photos: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    model = get_model_or_404(db, model_no)
    if not photos:
        raise HTTPException(status_code=422, detail="At least one photo is required")
    saved: list[Photo] = []
    try:
        for upload in photos:
            saved.append(await save_photo(db, model, upload))
        db.commit()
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
    return {"photos": [photo_dict(photo, model) for photo in saved]}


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
    rows = query.order_by(Photo.id.asc()).offset(offset).limit(limit).all()
    model_ids = {row.model_id for row in rows}
    models = {model.id: model for model in db.query(Model).filter(Model.id.in_(model_ids)).all()} if model_ids else {}
    return {
        "items": [photo_dict(photo, models.get(photo.model_id)) for photo in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@app.post("/api/photos/index", dependencies=api_security)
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
    return {"indexed": indexed, "skipped": skipped, "errors": errors, "ai": ai.engine_info()}


@app.post("/api/search/image", dependencies=api_security)
async def search_image(
    file: UploadFile = File(...),
    top_k: int = Form(12),
    exclude_model_no: str | None = Form(None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if top_k < 1 or top_k > 100:
        raise HTTPException(status_code=422, detail="top_k must be between 1 and 100")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty search image")
    try:
        with Image.open(io.BytesIO(data)) as image:
            image.load()
            query_result = ai.embed_image(image.convert("RGB"))
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Unsupported or corrupt search image") from exc

    query_vector = query_result["vector"]
    candidates: list[tuple[float, Photo]] = []
    backend = "python-json"

    if IS_POSTGRES and Vector is not None and len(query_vector) == VECTOR_DIM and hasattr(Photo, "embedding"):
        try:
            distance = Photo.embedding.cosine_distance(query_vector)
            rows = (
                db.query(Photo, distance.label("distance"))
                .filter(Photo.embedding.isnot(None))
                .order_by(distance)
                .limit(max(top_k * 3, top_k))
                .all()
            )
            for photo, dist in rows:
                candidates.append((max(0.0, min(1.0, 1.0 - float(dist))), photo))
            if rows:
                backend = "pgvector"
        except Exception:
            db.rollback()
            candidates = []

    if not candidates:
        rows = db.query(Photo).filter(Photo.embedding_json != "").all()
        for photo in rows:
            try:
                vector = json.loads(photo.embedding_json or "[]")
            except Exception:
                continue
            if len(vector) != len(query_vector):
                continue
            candidates.append((max(0.0, ai.cosine(query_vector, vector)), photo))
        candidates.sort(key=lambda item: item[0], reverse=True)

    model_ids = {photo.model_id for _, photo in candidates}
    models = {model.id: model for model in db.query(Model).filter(Model.id.in_(model_ids)).all()} if model_ids else {}
    results: list[dict[str, Any]] = []
    for score, photo in candidates:
        model = models.get(photo.model_id)
        if exclude_model_no and model is not None and model.model_no == exclude_model_no.strip():
            continue
        item = photo_dict(photo, model)
        item["score"] = round(score, 6)
        item["match_pct"] = round(score * 100, 2)
        results.append(item)
        if len(results) >= top_k:
            break

    return {
        "query_engine": query_result["engine"],
        "query_dim": query_result["dim"],
        "fallback_errors": query_result.get("fallback_errors", []),
        "search_backend": backend,
        "results": results,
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
    model = db.query(Model).filter(or_(Model.qr_id == qr_id, Model.model_no == qr_id)).one_or_none()
    if model is None:
        raise HTTPException(status_code=404, detail="QR code not found")
    rows = db.query(Photo).filter(Photo.model_id == model.id).order_by(Photo.id.asc()).all()
    return {"model": model_dict(model, rows), "qr_payload": qr_payload(model)}


@app.get("/api/models/{model_no}/qr.png", dependencies=api_security)
def get_model_qr_png(model_no: str, db: Session = Depends(get_db)) -> Response:
    model = get_model_or_404(db, model_no)
    return Response(content=make_qr_png(qr_payload(model)), media_type="image/png")


HEADER_ALIASES: dict[str, set[str]] = {
    "model_no": {"model no", "model number", "model", "design code", "code", "sku", "item code"},
    "name": {"design name", "name", "design", "item", "item name"},
    "customer": {"customer", "customer name", "client", "buyer"},
    "material": {"material", "fabric", "fabric type"},
    "qty": {"qty", "quantity", "required qty", "required quantity", "count"},
    "status": {"status", "order status", "state"},
    "order_date": {"order date", "ordered date", "date"},
    "dispatch_date": {"dispatch date", "dispatched date", "delivery date", "delivered date"},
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
    text = str(value).strip()
    if not text:
        return ""
    for pattern in DATE_PATTERNS:
        try:
            return datetime.strptime(text, pattern).date().isoformat()
        except ValueError:
            continue
    return ""


def serializable(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    return value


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
    if not model_no:
        return signatures
    rows = db.query(ExcelRecord).filter(ExcelRecord.model_no == model_no).all()
    for row in rows:
        try:
            payload = json.loads(row.payload_json or "{}")
        except Exception:
            payload = {}
        values = {ALIAS_TO_FIELD.get(normalize_header(k), ""): v for k, v in payload.items()}
        signatures.add(record_signature(row.model_no, values, row.order_date or "", row.dispatch_date or ""))
    return signatures


def excel_record_dict(record: ExcelRecord) -> dict[str, Any]:
    try:
        payload = json.loads(record.payload_json or "{}")
    except Exception:
        payload = {}
    return {
        "id": record.id,
        "source_file": record.source_file,
        "sheet": record.sheet,
        "excel_row": record.excel_row,
        "model_no": record.model_no or "",
        "order_date": record.order_date or "",
        "dispatch_date": record.dispatch_date or "",
        "payload": payload,
        "created_at": record.created_at.isoformat() if record.created_at else None,
    }


@app.post("/api/excel/import", dependencies=api_security)
async def import_excel(
    file: UploadFile = File(...),
    skip_duplicates: bool = Query(True),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    from openpyxl import load_workbook

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty Excel file")
    try:
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not read Excel workbook: {exc}") from exc

    catalogue_model_nos = {row[0] for row in db.query(Model.model_no).all()}
    signature_cache: dict[str, set[tuple[str, ...]]] = {}
    inserted: list[ExcelRecord] = []
    duplicate_rows = 0
    unmatched_rows = 0
    empty_rows = 0
    sheet_summaries: list[dict[str, Any]] = []

    for worksheet in workbook.worksheets:
        rows = worksheet.iter_rows(values_only=True)
        try:
            header_values = next(rows)
        except StopIteration:
            sheet_summaries.append({"sheet": worksheet.title, "inserted": 0, "skipped": 0})
            continue
        headers = [str(h).strip() if h is not None else "" for h in header_values]
        fields = [ALIAS_TO_FIELD.get(normalize_header(header), "") for header in headers]
        sheet_inserted = 0
        sheet_skipped = 0

        for excel_row, values in enumerate(rows, start=2):
            if values is None or all(v is None or str(v).strip() == "" for v in values):
                empty_rows += 1
                continue
            raw = {headers[i] or f"Column {i + 1}": serializable(values[i]) for i in range(min(len(headers), len(values)))}
            mapped: dict[str, Any] = {}
            for field, value in zip(fields, values):
                if field and field not in mapped:
                    mapped[field] = value
            model_no = str(mapped.get("model_no") or "").strip()
            order_date = normalize_date(mapped.get("order_date"))
            dispatch_date = normalize_date(mapped.get("dispatch_date"))
            signature = record_signature(model_no, mapped, order_date, dispatch_date)
            if model_no not in signature_cache:
                signature_cache[model_no] = existing_signatures(db, model_no)
            if skip_duplicates and signature in signature_cache[model_no]:
                duplicate_rows += 1
                sheet_skipped += 1
                continue

            record = ExcelRecord(
                source_file=file.filename or "workbook.xlsx",
                sheet=worksheet.title,
                excel_row=excel_row,
                model_no=model_no,
                order_date=order_date,
                dispatch_date=dispatch_date,
                payload_json=json.dumps(raw, ensure_ascii=False, default=str),
            )
            db.add(record)
            inserted.append(record)
            signature_cache[model_no].add(signature)
            sheet_inserted += 1
            if model_no and model_no not in catalogue_model_nos:
                unmatched_rows += 1
        sheet_summaries.append({"sheet": worksheet.title, "inserted": sheet_inserted, "skipped": sheet_skipped})

    db.commit()
    for record in inserted:
        db.refresh(record)
    return {
        "source_file": file.filename or "workbook.xlsx",
        "inserted": len(inserted),
        "duplicate_rows": duplicate_rows,
        "unmatched_rows": unmatched_rows,
        "empty_rows": empty_rows,
        "sheets": sheet_summaries,
        "records": [excel_record_dict(record) for record in inserted],
    }


def query_excel_records(
    db: Session,
    q: str | None,
    model_no: str | None,
    date_field: str,
    from_date: str | None,
    to_date: str | None,
    exact: bool,
) -> list[ExcelRecord]:
    if date_field not in {"order_date", "dispatch_date"}:
        raise HTTPException(status_code=422, detail="field must be order_date or dispatch_date")
    query = db.query(ExcelRecord)
    if q:
        pattern = f"%{q.strip()}%"
        query = query.filter(or_(ExcelRecord.payload_json.ilike(pattern), ExcelRecord.model_no.ilike(pattern)))
    if model_no:
        query = query.filter(ExcelRecord.model_no.ilike(f"%{model_no.strip()}%"))
    column = ExcelRecord.order_date if date_field == "order_date" else ExcelRecord.dispatch_date
    if exact and from_date:
        query = query.filter(column == from_date)
    else:
        if from_date:
            query = query.filter(column >= from_date)
        if to_date:
            query = query.filter(column <= to_date)
    return query.order_by(column.asc(), ExcelRecord.id.asc()).all()


@app.get("/api/excel/records", dependencies=api_security)
def list_excel_records(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    field: str = Query("order_date", alias="field"),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    exact: bool = Query(False),
    limit: int = Query(500, ge=1, le=5000),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    rows = query_excel_records(db, q, model_no, field, from_date, to_date, exact)
    return {
        "items": [excel_record_dict(record) for record in rows[offset : offset + limit]],
        "total": len(rows),
        "limit": limit,
        "offset": offset,
    }


@app.get("/api/excel/export", dependencies=api_security)
def export_excel_records(
    q: str | None = Query(None),
    model_no: str | None = Query(None),
    field: str = Query("order_date", alias="field"),
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    exact: bool = Query(False),
    db: Session = Depends(get_db),
) -> Response:
    from openpyxl import Workbook

    rows = query_excel_records(db, q, model_no, field, from_date, to_date, exact)
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Excel Records"
    sheet.append(["Source File", "Sheet", "Excel Row", "Model No", "Order Date", "Dispatch Date", "Raw JSON"])
    for record in rows:
        sheet.append([
            record.source_file,
            record.sheet,
            record.excel_row,
            record.model_no or "",
            record.order_date or "",
            record.dispatch_date or "",
            record.payload_json,
        ])
    out = io.BytesIO()
    workbook.save(out)
    return Response(
        content=out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=yindu-excel-records.xlsx"},
    )
