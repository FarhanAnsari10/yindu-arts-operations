"""Database layer. PostgreSQL + pgvector in production; SQLite for zero-config local runs.

Embeddings are always stored as JSON (portable). On PostgreSQL a pgvector
`embedding` column mirrors the vector and an HNSW cosine index serves search;
on SQLite cosine is computed in Python over the JSON vectors.
"""
import os
from datetime import datetime, timezone
from pathlib import Path

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parents[1] / ".env", override=False)
except Exception:
    pass

from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKey, Integer, Text, create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

def _normalize_database_url(raw_url: str) -> str:
    url = (raw_url or "").strip() or "sqlite:///./yindu.db"
    if url.startswith("postgres://"):
        return "postgresql+psycopg2://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg2://" + url[len("postgresql://") :]
    return url


DATABASE_URL = _normalize_database_url(os.getenv("DATABASE_URL", "sqlite:///./yindu.db"))
VECTOR_DIM = int(os.getenv("VECTOR_DIM", "384"))  # DINOv2-small default
IS_POSTGRES = DATABASE_URL.startswith("postgres")

Vector = None
if IS_POSTGRES:
    try:
        from pgvector.sqlalchemy import Vector as _Vector

        Vector = _Vector
    except Exception:  # pgvector package missing -> JSON path still works
        Vector = None

connect_args = (
    {"check_same_thread": False}
    if DATABASE_URL.startswith("sqlite")
    else {"connect_timeout": 10}
)
engine_kwargs: dict = {"connect_args": connect_args, "pool_pre_ping": True}
if IS_POSTGRES:
    engine_kwargs["pool_recycle"] = 240
engine = create_engine(DATABASE_URL, **engine_kwargs)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def _utcnow():
    return datetime.now(timezone.utc)


class Model(Base):
    __tablename__ = "models"
    id = Column(Integer, primary_key=True)
    model_no = Column(Text, unique=True, nullable=False, index=True)
    name = Column(Text, nullable=False)
    category = Column(Text, default="", index=True)
    maker = Column(Text, default="")
    material = Column(Text, default="")
    cost = Column(Float, default=0)
    description = Column(Text, default="")
    remarks = Column(Text, default="")
    ai_metadata_json = Column(Text, default="")
    qr_id = Column(Text, unique=True, nullable=False, index=True)
    model_date = Column(Text, default="", index=True)  # ISO YYYY-MM-DD (editable creation/design date)
    version = Column(Integer, default=1, nullable=False)
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, index=True)


class Photo(Base):
    __tablename__ = "photos"
    id = Column(Integer, primary_key=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="CASCADE"), index=True, nullable=False)
    sort_order = Column(Integer, default=0, nullable=False, index=True)
    storage_path = Column(Text, nullable=False)
    thumb_path = Column(Text, default="")
    cloudinary_public_id = Column(Text, default="")
    image_sha256 = Column(Text, default="", index=True)
    embedding_json = Column(Text, default="")  # JSON list[float], portable store
    embedding_engine = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow)

    if IS_POSTGRES and Vector is not None:
        embedding = Column(Vector(VECTOR_DIM), nullable=True)


class ExcelRecord(Base):
    __tablename__ = "excel_records"
    id = Column(Integer, primary_key=True)
    batch_id = Column(Text, default="", index=True)
    source_file = Column(Text, nullable=False)
    sheet = Column(Text, nullable=False)
    excel_row = Column(Integer, nullable=False)
    model_no = Column(Text, default="", index=True)
    design_name = Column(Text, default="")
    category = Column(Text, default="")
    maker = Column(Text, default="")
    material = Column(Text, default="")
    customer = Column(Text, default="", index=True)
    qty = Column(Text, default="")
    status = Column(Text, default="", index=True)
    order_date = Column(Text, default="", index=True)     # ISO YYYY-MM-DD when recognisable
    dispatch_date = Column(Text, default="", index=True)  # ISO YYYY-MM-DD when recognisable
    dates_json = Column(Text, default="{}")               # JSON {col_name: ISO YYYY-MM-DD}
    remarks = Column(Text, default="")
    payload_json = Column(Text, nullable=False)           # raw row, preserved verbatim
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)
    uid = Column(Text, unique=True, nullable=False, index=True)
    username = Column(Text, unique=True, nullable=False, index=True)
    name = Column(Text, nullable=False)
    email = Column(Text, default="")
    initials = Column(Text, default="")
    designation = Column(Text, default="")
    tint = Column(Text, default="sage")
    role = Column(Text, nullable=False, default="employee")
    password_hash = Column(Text, nullable=False)
    must_change_password = Column(Boolean, default=False, nullable=False)
    active = Column(Boolean, default=True, nullable=False)
    totp_secret_enc = Column(Text, default="")
    totp_pending_secret_enc = Column(Text, default="")
    totp_enabled = Column(Boolean, default=False, nullable=False)
    totp_enrolled_at = Column(DateTime(timezone=True), nullable=True)
    last_totp_step = Column(Integer, default=0, nullable=False)
    backup_codes_hash_json = Column(Text, default="[]")
    failed_login_attempts = Column(Integer, default=0, nullable=False)
    locked_until = Column(DateTime(timezone=True), nullable=True)
    token_version = Column(Integer, default=1, nullable=False)
    last_login_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class UserSession(Base):
    __tablename__ = "user_sessions"
    id = Column(Integer, primary_key=True)
    jti = Column(Text, unique=True, nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    revoked = Column(Boolean, default=False, nullable=False)
    ip_address = Column(Text, default="")
    user_agent = Column(Text, default="")
    expires_at = Column(DateTime(timezone=True), nullable=False)
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(Integer, primary_key=True)
    user_uid = Column(Text, default="", index=True)
    username = Column(Text, default="")
    user_name = Column(Text, default="")
    role = Column(Text, default="")
    action = Column(Text, nullable=False, index=True)
    detail = Column(Text, default="")
    ip_address = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)


class RagParentDoc(Base):
    __tablename__ = "rag_parent_docs"
    id = Column(Integer, primary_key=True)
    doc_id = Column(Text, unique=True, nullable=False, index=True)
    page_content = Column(Text, default="", nullable=False)
    metadata_json = Column(Text, default="{}", nullable=False)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class RagVector(Base):
    __tablename__ = "rag_vectors"
    id = Column(Integer, primary_key=True)
    kind = Column(Text, nullable=False, index=True)  # visual | dinov2 | metadata
    doc_id = Column(Text, nullable=False, index=True)
    photo_id = Column(Integer, nullable=True)
    storage_path = Column(Text, default="")
    thumb_path = Column(Text, default="")
    child_kind = Column(Text, default="")
    category = Column(Text, default="")
    ai_category = Column(Text, default="")
    content = Column(Text, default="")
    embedding_json = Column(Text, nullable=False)
    dim = Column(Integer, default=0, nullable=False)
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class Order(Base):
    __tablename__ = "orders"
    id = Column(Integer, primary_key=True)
    order_code = Column(Text, unique=True, nullable=False, index=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="SET NULL"), nullable=True, index=True)
    model_no = Column(Text, default="", index=True)
    item = Column(Text, default="")
    customer = Column(Text, default="", index=True)
    location = Column(Text, default="")
    required_qty = Column(Float, default=0.0, nullable=False)
    unit = Column(Text, default="pcs", nullable=False)
    factory_name = Column(Text, default="", index=True)
    order_rate = Column(Float, default=0.0, nullable=False)
    total_value = Column(Float, default=0.0, nullable=False)
    order_date = Column(Text, default="", index=True)
    dispatch_date = Column(Text, default="", index=True)
    expected_completion_date = Column(Text, default="", index=True)
    delivery_date = Column(Text, default="", index=True)
    order_placed_by = Column(Text, default="")
    assigned_employee = Column(Text, default="", index=True)
    status = Column(Text, default="Order Placed", nullable=False, index=True)
    notes = Column(Text, default="")
    remarks = Column(Text, default="")
    version = Column(Integer, default=1, nullable=False)
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class OrderFollowUp(Base):
    __tablename__ = "order_follow_ups"
    id = Column(Integer, primary_key=True)
    order_id = Column(Integer, ForeignKey("orders.id", ondelete="CASCADE"), nullable=False, index=True)
    order_code = Column(Text, default="", index=True)
    model_no = Column(Text, default="", index=True)
    follow_up_date = Column(Text, default="", index=True)
    employee_name = Column(Text, default="", index=True)
    contact = Column(Text, default="")
    details = Column(Text, default="")
    current_progress = Column(Text, default="")
    pending_work = Column(Text, default="")
    next_follow_up_date = Column(Text, default="", index=True)
    remarks = Column(Text, default="")
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class SampleDispatch(Base):
    __tablename__ = "sample_dispatches"
    id = Column(Integer, primary_key=True)
    sample_code = Column(Text, unique=True, nullable=False, index=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="SET NULL"), nullable=True, index=True)
    model_no = Column(Text, default="", index=True)
    model_image_url = Column(Text, default="")
    factory_name = Column(Text, default="", index=True)
    sample_sent_by = Column(Text, default="")
    sample_sending_date = Column(Text, default="", index=True)
    sent_sample_image_path = Column(Text, default="")
    sent_sample_image_url = Column(Text, default="")
    sample_returning_date = Column(Text, default="", index=True)
    receiving_factory_name = Column(Text, default="")
    sample_received_by = Column(Text, default="")
    remark_1 = Column(Text, default="")
    remark_2 = Column(Text, default="")
    extra_cols_json = Column(Text, default="{}", nullable=False)
    history_json = Column(Text, default="[]", nullable=False)
    version = Column(Integer, default=1, nullable=False)
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="")
    updated_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class PricingRecord(Base):
    __tablename__ = "pricing_records"
    id = Column(Integer, primary_key=True)
    pricing_code = Column(Text, unique=True, nullable=False, index=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="SET NULL"), nullable=True, index=True)
    model_no = Column(Text, default="", index=True)
    product_image_url = Column(Text, default="")
    rate = Column(Float, default=0.0, nullable=False)
    quantity = Column(Float, default=1.0, nullable=False)
    total_amount = Column(Float, default=0.0, nullable=False)
    factory_name = Column(Text, default="", index=True)
    work_type = Column(Text, default="", index=True)
    price_date = Column(Text, default="", index=True)
    unit = Column(Text, default="Per Piece", nullable=False)
    custom_unit = Column(Text, default="")
    remarks = Column(Text, default="")
    extra_cols_json = Column(Text, default="{}", nullable=False)
    history_json = Column(Text, default="[]", nullable=False)
    version = Column(Integer, default=1, nullable=False)
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="")
    updated_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class CustomFieldConfig(Base):
    __tablename__ = "custom_field_configs"
    id = Column(Integer, primary_key=True)
    module_key = Column(Text, unique=True, nullable=False, index=True)  # sample_dispatches | pricing_records
    columns_json = Column(Text, default="[]", nullable=False)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class CostingPaper(Base):
    __tablename__ = "costing_papers"
    id = Column(Integer, primary_key=True)
    paper_code = Column(Text, unique=True, nullable=False, index=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="CASCADE"), nullable=False, index=True)
    model_no = Column(Text, default="", index=True)
    title = Column(Text, nullable=False)
    notes = Column(Text, default="")
    pages_json = Column(Text, default="[]", nullable=False)
    version = Column(Integer, default=1, nullable=False)
    version_history_json = Column(Text, default="[]", nullable=False)
    uploaded_by_uid = Column(Text, default="")
    uploaded_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class Dispatch(Base):
    __tablename__ = "dispatches"
    id = Column(Integer, primary_key=True)
    dispatch_code = Column(Text, unique=True, nullable=False, index=True)
    order_id = Column(Integer, ForeignKey("orders.id", ondelete="CASCADE"), nullable=False, index=True)
    order_code = Column(Text, default="", index=True)
    qty = Column(Float, default=0.0, nullable=False)
    dispatch_date = Column(Text, default="", index=True)
    by_name = Column(Text, default="")
    note = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class CostingRecord(Base):
    __tablename__ = "costings"
    id = Column(Integer, primary_key=True)
    costing_code = Column(Text, unique=True, nullable=False, index=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="SET NULL"), nullable=True, index=True)
    model_no = Column(Text, default="", index=True)
    order_id = Column(Integer, ForeignKey("orders.id", ondelete="SET NULL"), nullable=True, index=True)
    order_code = Column(Text, default="", index=True)
    title = Column(Text, default="")
    status = Column(Text, default="Estimated", nullable=False, index=True)  # Estimated | Confirmed
    method = Column(Text, default="per_hour", nullable=False)  # per_hour | per_minute | per_piece | quantity_based | material_based | labour_based | hourly_labour | hybrid
    quantity = Column(Float, default=1.0, nullable=False)
    rate_per_piece = Column(Float, default=0.0, nullable=False)
    hours = Column(Float, default=0.0, nullable=False)
    minutes = Column(Float, default=0.0, nullable=False)
    hourly_rate = Column(Float, default=0.0, nullable=False)
    per_minute_rate = Column(Float, default=0.0, nullable=False)
    labour_hours = Column(Float, default=0.0, nullable=False)
    labour_minutes = Column(Float, default=0.0, nullable=False)
    labour_hourly_rate = Column(Float, default=0.0, nullable=False)
    labour_cost = Column(Float, default=0.0, nullable=False)
    material_cost = Column(Float, default=0.0, nullable=False)
    additional_labour_cost = Column(Float, default=0.0, nullable=False)
    additional_charges = Column(Float, default=0.0, nullable=False)
    operational_cost = Column(Float, default=0.0, nullable=False)
    custom_charges_json = Column(Text, default="[]", nullable=False)
    work_items_json = Column(Text, default="[]", nullable=False)
    adjustment_amount = Column(Float, default=0.0, nullable=False)
    subtotal_cost = Column(Float, default=0.0, nullable=False)
    total_cost = Column(Float, default=0.0, nullable=False)
    cost_per_piece = Column(Float, default=0.0, nullable=False)
    notes = Column(Text, default="")
    costing_by = Column(Text, default="")
    version = Column(Integer, default=1, nullable=False)
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="")
    updated_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, index=True)


class WorkCategory(Base):
    __tablename__ = "work_categories"
    id = Column(Integer, primary_key=True)
    parent_id = Column(Integer, ForeignKey("work_categories.id", ondelete="CASCADE"), nullable=True, index=True)
    level = Column(Text, default="work_type", nullable=False, index=True)  # main | subcategory | work_type
    name = Column(Text, nullable=False, index=True)
    code = Column(Text, default="", index=True)
    description = Column(Text, default="")
    default_hourly_rate = Column(Float, default=0.0, nullable=False)
    sort_order = Column(Integer, default=0, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False, index=True)
    is_system = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class CostingWorkItem(Base):
    __tablename__ = "costing_work_items"
    id = Column(Integer, primary_key=True)
    costing_id = Column(Integer, ForeignKey("costings.id", ondelete="CASCADE"), nullable=False, index=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="SET NULL"), nullable=True, index=True)
    model_no = Column(Text, default="", index=True)
    order_id = Column(Integer, ForeignKey("orders.id", ondelete="SET NULL"), nullable=True, index=True)
    work_category_id = Column(Integer, ForeignKey("work_categories.id", ondelete="SET NULL"), nullable=True, index=True)
    main_category = Column(Text, default="", index=True)
    subcategory = Column(Text, default="", index=True)
    work_type = Column(Text, default="", index=True)
    method = Column(Text, default="per_hour", nullable=False)
    hours = Column(Float, default=0.0, nullable=False)
    minutes = Column(Float, default=0.0, nullable=False)
    hourly_rate = Column(Float, default=0.0, nullable=False)
    per_minute_rate = Column(Float, default=0.0, nullable=False)
    quantity = Column(Float, default=1.0, nullable=False)
    rate_per_piece = Column(Float, default=0.0, nullable=False)
    labour_cost = Column(Float, default=0.0, nullable=False)
    material_cost = Column(Float, default=0.0, nullable=False)
    additional_charges = Column(Float, default=0.0, nullable=False)
    total_cost = Column(Float, default=0.0, nullable=False)
    notes = Column(Text, default="")
    sort_order = Column(Integer, default=0, nullable=False)
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class ModelWorkCategory(Base):
    __tablename__ = "model_work_categories"
    id = Column(Integer, primary_key=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="CASCADE"), nullable=False, index=True)
    model_no = Column(Text, default="", index=True)
    work_category_id = Column(Integer, ForeignKey("work_categories.id", ondelete="SET NULL"), nullable=True, index=True)
    main_category = Column(Text, default="", index=True)
    subcategory = Column(Text, default="", index=True)
    work_type = Column(Text, default="", index=True)
    method = Column(Text, default="per_hour", nullable=False)
    hours = Column(Float, default=0.0, nullable=False)
    minutes = Column(Float, default=0.0, nullable=False)
    hourly_rate = Column(Float, default=0.0, nullable=False)
    per_minute_rate = Column(Float, default=0.0, nullable=False)
    quantity = Column(Float, default=1.0, nullable=False)
    rate_per_piece = Column(Float, default=0.0, nullable=False)
    labour_cost = Column(Float, default=0.0, nullable=False)
    material_cost = Column(Float, default=0.0, nullable=False)
    additional_charges = Column(Float, default=0.0, nullable=False)
    total_cost = Column(Float, default=0.0, nullable=False)
    notes = Column(Text, default="")
    sort_order = Column(Integer, default=0, nullable=False)
    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class MaterialItem(Base):
    __tablename__ = "materials"
    id = Column(Integer, primary_key=True)
    code = Column(Text, unique=True, nullable=False, index=True)
    name = Column(Text, unique=True, nullable=False, index=True)
    category = Column(Text, default="")
    unit = Column(Text, default="pcs", nullable=False)
    stock_qty = Column(Float, default=0.0, nullable=False)
    reorder_level = Column(Float, default=0.0, nullable=False)
    unit_cost = Column(Float, default=0.0, nullable=False)
    notes = Column(Text, default="")
    remarks = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class ModelMaterialRequirement(Base):
    __tablename__ = "model_material_requirements"
    id = Column(Integer, primary_key=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="CASCADE"), nullable=False, index=True)
    model_no = Column(Text, default="", index=True)
    material_id = Column(Integer, ForeignKey("materials.id", ondelete="SET NULL"), nullable=True, index=True)
    material_name = Column(Text, nullable=False)
    required_qty = Column(Float, default=1.0, nullable=False)
    unit = Column(Text, default="pcs", nullable=False)
    notes = Column(Text, default="")


class MaterialAllocation(Base):
    __tablename__ = "material_allocations"
    id = Column(Integer, primary_key=True)
    request_code = Column(Text, unique=True, nullable=False, index=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="SET NULL"), nullable=True, index=True)
    model_no = Column(Text, default="", index=True)
    material_id = Column(Integer, ForeignKey("materials.id", ondelete="SET NULL"), nullable=True, index=True)
    material_name = Column(Text, nullable=False, index=True)
    required_qty = Column(Float, default=0.0, nullable=False)
    unit = Column(Text, default="pcs", nullable=False)
    qty_label = Column(Text, default="")
    note = Column(Text, default="")
    remarks = Column(Text, default="")
    status = Column(Text, default="Pending", nullable=False, index=True)  # Pending | Approved | Rejected
    requested_by_uid = Column(Text, default="", index=True)
    requested_by_name = Column(Text, default="")
    decided_by_uid = Column(Text, default="")
    decided_by_name = Column(Text, default="")
    decided_at = Column(DateTime(timezone=True), nullable=True)
    history_json = Column(Text, default="[]", nullable=False)
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class MaterialMovement(Base):
    __tablename__ = "material_movements"
    id = Column(Integer, primary_key=True)
    material_id = Column(Integer, ForeignKey("materials.id", ondelete="SET NULL"), nullable=True, index=True)
    material_name = Column(Text, nullable=False, index=True)
    allocation_id = Column(Integer, ForeignKey("material_allocations.id", ondelete="SET NULL"), nullable=True, index=True)
    request_code = Column(Text, default="", index=True)
    model_no = Column(Text, default="", index=True)
    change_qty = Column(Float, nullable=False)
    balance_after = Column(Float, nullable=False)
    movement_type = Column(Text, nullable=False, index=True)  # stock_in | stock_adjust | allocation_approved
    actor_uid = Column(Text, default="")
    actor_name = Column(Text, default="")
    note = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)


class MonthlyOrderSheet(Base):
    __tablename__ = "monthly_order_sheets"
    id = Column(Integer, primary_key=True)
    parent_sheet_id = Column(Integer, ForeignKey("monthly_order_sheets.id", ondelete="CASCADE"), nullable=True, index=True)
    record_type = Column(Text, default="monthly", nullable=False, index=True)  # monthly | daily
    year = Column(Integer, nullable=False, index=True)
    month = Column(Integer, nullable=False, index=True)
    day = Column(Integer, nullable=True, index=True)
    record_date = Column(Text, default="", index=True)  # YYYY-MM-DD for daily records
    title = Column(Text, nullable=False)
    custom_columns_json = Column(Text, default="[]", nullable=False)
    columns_config_json = Column(Text, default="", nullable=False)
    notes = Column(Text, default="")
    version = Column(Integer, default=1, nullable=False)
    is_archived = Column(Boolean, default=False, nullable=False)
    is_deleted = Column(Boolean, default=False, nullable=False, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    deleted_by_uid = Column(Text, default="")
    deleted_by_name = Column(Text, default="")
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class MonthlyOrderRow(Base):
    __tablename__ = "monthly_order_rows"
    id = Column(Integer, primary_key=True)
    sheet_id = Column(Integer, ForeignKey("monthly_order_sheets.id", ondelete="CASCADE"), nullable=False, index=True)
    row_order = Column(Integer, default=0, nullable=False, index=True)
    entry_date = Column(Text, default="", index=True)  # Actual date YYYY-MM-DD inside its monthly folder
    model_id = Column(Integer, ForeignKey("models.id", ondelete="SET NULL"), nullable=True, index=True)
    model_no = Column(Text, default="", index=True)
    image_url = Column(Text, default="")
    quantity = Column(Text, default="")
    order_date = Column(Text, default="", index=True)
    material_dispatch_date = Column(Text, default="", index=True)
    received_designs = Column(Text, default="")
    sent_pieces = Column(Text, default="")
    sent_pieces_date = Column(Text, default="", index=True)
    delivery_date = Column(Text, default="", index=True)
    delivery_status = Column(Text, default="Estimated")
    factory_pax = Column(Text, default="")
    costing_by = Column(Text, default="")
    costing_id = Column(Integer, ForeignKey("costings.id", ondelete="SET NULL"), nullable=True)
    remarks = Column(Text, default="")
    extra_cols_json = Column(Text, default="{}", nullable=False)
    version = Column(Integer, default=1, nullable=False)
    is_deleted = Column(Boolean, default=False, nullable=False, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    deleted_by_uid = Column(Text, default="")
    deleted_by_name = Column(Text, default="")
    updated_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class MonthlyRowSentEntry(Base):
    __tablename__ = "monthly_row_sent_entries"
    id = Column(Integer, primary_key=True)
    row_id = Column(Integer, ForeignKey("monthly_order_rows.id", ondelete="CASCADE"), nullable=False, index=True)
    sheet_id = Column(Integer, ForeignKey("monthly_order_sheets.id", ondelete="CASCADE"), nullable=False, index=True)
    quantity = Column(Float, default=0.0, nullable=False)
    unit = Column(Text, default="pcs", nullable=False)
    sent_date = Column(Text, default="", index=True)  # ISO YYYY-MM-DD
    remarks = Column(Text, default="")
    sort_order = Column(Integer, default=0, nullable=False)
    is_deleted = Column(Boolean, default=False, nullable=False, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    deleted_by_uid = Column(Text, default="")
    deleted_by_name = Column(Text, default="")
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="")
    updated_by_name = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class RecycleBinItem(Base):
    __tablename__ = "recycle_bin_items"
    id = Column(Integer, primary_key=True)
    item_type = Column(Text, nullable=False, index=True)
    original_id = Column(Text, default="", index=True)
    item_name = Column(Text, nullable=False)
    section = Column(Text, default="Excel Manager", nullable=False, index=True)
    original_year = Column(Integer, nullable=True, index=True)
    original_month = Column(Integer, nullable=True, index=True)
    original_parent_id = Column(Integer, nullable=True, index=True)
    original_location = Column(Text, default="")
    image_preview_url = Column(Text, default="")
    snapshot_json = Column(Text, default="{}", nullable=False)
    asset_refs_json = Column(Text, default="[]", nullable=False)
    status = Column(Text, default="deleted", nullable=False, index=True)  # deleted | restored | purged
    deleted_by_uid = Column(Text, default="")
    deleted_by_name = Column(Text, default="")
    deleted_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    restored_by_uid = Column(Text, default="")
    restored_by_name = Column(Text, default="")
    restored_at = Column(DateTime(timezone=True), nullable=True)
    purged_by_uid = Column(Text, default="")
    purged_by_name = Column(Text, default="")
    purged_at = Column(DateTime(timezone=True), nullable=True)


class RecordRemark(Base):
    __tablename__ = "record_remarks"
    id = Column(Integer, primary_key=True)
    entity_type = Column(Text, nullable=False, index=True)
    entity_id = Column(Text, nullable=False, index=True)
    entity_label = Column(Text, default="")
    remark_type = Column(Text, default="general", nullable=False, index=True)
    text = Column(Text, nullable=False)
    edit_history_json = Column(Text, default="[]", nullable=False)
    created_by_uid = Column(Text, default="")
    created_by_name = Column(Text, default="", index=True)
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_by_uid = Column(Text, default="")
    updated_by_name = Column(Text, default="")
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)
    is_deleted = Column(Boolean, default=False, nullable=False, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    deleted_by_name = Column(Text, default="")


def _pg_existing_columns(conn) -> dict[str, set[str]]:
    rows = conn.execute(
        text(
            "SELECT table_name, column_name "
            "FROM information_schema.columns "
            "WHERE table_schema = current_schema()"
        )
    ).fetchall()
    cols: dict[str, set[str]] = {}
    for tbl, col in rows:
        cols.setdefault(tbl, set()).add(col)
    return cols


def _pg_existing_indexes(conn) -> set[str]:
    rows = conn.execute(
        text(
            "SELECT indexname "
            "FROM pg_indexes "
            "WHERE schemaname = current_schema()"
        )
    ).fetchall()
    return {row[0] for row in rows}


def _pg_has_extension(conn, ext_name: str) -> bool:
    row = conn.execute(
        text("SELECT 1 FROM pg_extension WHERE extname = :name"),
        {"name": ext_name},
    ).first()
    return row is not None


def _run_pg_ddl_isolated(sql: str, retries: int = 4) -> None:
    """Run a single PostgreSQL DDL statement in its own short transaction.

    Prevents holding AccessExclusiveLock across multiple tables at once
    (which deadlocks with live queries during zero-downtime Render deploys).
    """
    import time
    from sqlalchemy.exc import OperationalError

    for attempt in range(retries):
        try:
            with engine.begin() as conn:
                conn.execute(text("SET LOCAL lock_timeout = '5s'"))
                conn.execute(text(sql))
            return
        except OperationalError as exc:
            orig = getattr(exc, "orig", None)
            pgcode = getattr(orig, "pgcode", None)
            msg = str(exc).lower()
            is_lock_race = pgcode in {"40P01", "55P03"} or "deadlock detected" in msg or "lock timeout" in msg
            if is_lock_race and attempt < retries - 1:
                time.sleep(0.5 * (attempt + 1))
                continue
            raise


def init_db():
    if IS_POSTGRES:
        try:
            with engine.connect() as conn:
                has_vector = _pg_has_extension(conn, "vector")
            if not has_vector:
                _run_pg_ddl_isolated("CREATE EXTENSION IF NOT EXISTS vector")
        except Exception:
            pass
    Base.metadata.create_all(bind=engine)
    # Lightweight forward-compatible column migration for existing SQLite / Postgres DBs.
    excel_extra_cols = (
        "batch_id",
        "design_name",
        "category",
        "maker",
        "material",
        "customer",
        "qty",
        "status",
        "dates_json",
    )
    if IS_POSTGRES:
        # Inspect existing columns & indexes first so steady-state boots execute ZERO DDL
        # and never acquire AccessExclusiveLock against live traffic during rolling deploys.
        with engine.connect() as conn:
            pg_cols = _pg_existing_columns(conn)
            pg_indexes = _pg_existing_indexes(conn)

        pg_col_migrations: list[tuple[str, str, str]] = [
            ("models", "ai_metadata_json", "TEXT DEFAULT ''"),
            ("models", "model_date", "TEXT DEFAULT ''"),
            ("models", "remarks", "TEXT DEFAULT ''"),
            ("models", "version", "INTEGER DEFAULT 1"),
            ("models", "updated_at", "TIMESTAMPTZ DEFAULT NOW()"),
            ("materials", "remarks", "TEXT DEFAULT ''"),
            ("material_allocations", "remarks", "TEXT DEFAULT ''"),
            ("excel_records", "remarks", "TEXT DEFAULT ''"),
            ("orders", "remarks", "TEXT DEFAULT ''"),
            ("photos", "sort_order", "INTEGER DEFAULT 0"),
            ("photos", "cloudinary_public_id", "TEXT DEFAULT ''"),
            ("photos", "image_sha256", "TEXT DEFAULT ''"),
            ("costings", "minutes", "DOUBLE PRECISION DEFAULT 0"),
            ("costings", "per_minute_rate", "DOUBLE PRECISION DEFAULT 0"),
            ("costings", "labour_minutes", "DOUBLE PRECISION DEFAULT 0"),
            ("costings", "labour_cost", "DOUBLE PRECISION DEFAULT 0"),
            ("costings", "additional_charges", "DOUBLE PRECISION DEFAULT 0"),
            ("costings", "subtotal_cost", "DOUBLE PRECISION DEFAULT 0"),
            ("costings", "work_items_json", "TEXT DEFAULT '[]'"),
            ("costings", "version", "INTEGER DEFAULT 1"),
            ("monthly_order_sheets", "parent_sheet_id", "INTEGER"),
            ("monthly_order_sheets", "record_type", "TEXT DEFAULT 'monthly'"),
            ("monthly_order_sheets", "day", "INTEGER"),
            ("monthly_order_sheets", "record_date", "TEXT DEFAULT ''"),
            ("monthly_order_sheets", "columns_config_json", "TEXT DEFAULT ''"),
            ("monthly_order_sheets", "version", "INTEGER DEFAULT 1"),
            ("monthly_order_sheets", "is_archived", "BOOLEAN DEFAULT FALSE"),
            ("monthly_order_sheets", "is_deleted", "BOOLEAN DEFAULT FALSE"),
            ("monthly_order_sheets", "deleted_at", "TIMESTAMPTZ"),
            ("monthly_order_sheets", "deleted_by_uid", "TEXT DEFAULT ''"),
            ("monthly_order_sheets", "deleted_by_name", "TEXT DEFAULT ''"),
            ("monthly_order_rows", "entry_date", "TEXT DEFAULT ''"),
            ("monthly_order_rows", "version", "INTEGER DEFAULT 1"),
            ("monthly_order_rows", "is_deleted", "BOOLEAN DEFAULT FALSE"),
            ("monthly_order_rows", "deleted_at", "TIMESTAMPTZ"),
            ("monthly_order_rows", "deleted_by_uid", "TEXT DEFAULT ''"),
            ("monthly_order_rows", "deleted_by_name", "TEXT DEFAULT ''"),
            ("orders", "unit", "TEXT DEFAULT 'pcs'"),
            ("orders", "factory_name", "TEXT DEFAULT ''"),
            ("orders", "order_rate", "DOUBLE PRECISION DEFAULT 0"),
            ("orders", "total_value", "DOUBLE PRECISION DEFAULT 0"),
            ("orders", "expected_completion_date", "TEXT DEFAULT ''"),
            ("orders", "order_placed_by", "TEXT DEFAULT ''"),
            ("orders", "assigned_employee", "TEXT DEFAULT ''"),
            ("orders", "status", "TEXT DEFAULT 'Order Placed'"),
            ("orders", "version", "INTEGER DEFAULT 1"),
        ]
        for col_name in excel_extra_cols:
            default_val = "'{}'" if col_name == "dates_json" else "''"
            pg_col_migrations.append(("excel_records", col_name, f"TEXT DEFAULT {default_val}"))

        for tbl, col, col_def in pg_col_migrations:
            if col not in pg_cols.get(tbl, set()):
                _run_pg_ddl_isolated(f"ALTER TABLE {tbl} ADD COLUMN IF NOT EXISTS {col} {col_def}")

        pg_index_migrations: list[tuple[str, str]] = [
            ("ix_models_category", "CREATE INDEX IF NOT EXISTS ix_models_category ON models (category)"),
            ("ix_models_model_date", "CREATE INDEX IF NOT EXISTS ix_models_model_date ON models (model_date)"),
            ("ix_models_created_at", "CREATE INDEX IF NOT EXISTS ix_models_created_at ON models (created_at)"),
            ("ix_models_updated_at", "CREATE INDEX IF NOT EXISTS ix_models_updated_at ON models (updated_at)"),
            ("ix_photos_sort_order", "CREATE INDEX IF NOT EXISTS ix_photos_sort_order ON photos (sort_order)"),
            ("ix_monthly_sheets_parent", "CREATE INDEX IF NOT EXISTS ix_monthly_sheets_parent ON monthly_order_sheets (parent_sheet_id)"),
            ("ix_monthly_sheets_record_type", "CREATE INDEX IF NOT EXISTS ix_monthly_sheets_record_type ON monthly_order_sheets (record_type)"),
            ("ix_monthly_sheets_record_date", "CREATE INDEX IF NOT EXISTS ix_monthly_sheets_record_date ON monthly_order_sheets (record_date)"),
            ("ix_monthly_sheets_day", "CREATE INDEX IF NOT EXISTS ix_monthly_sheets_day ON monthly_order_sheets (day)"),
            ("ix_monthly_sheets_is_deleted", "CREATE INDEX IF NOT EXISTS ix_monthly_sheets_is_deleted ON monthly_order_sheets (is_deleted)"),
            ("ix_monthly_rows_entry_date", "CREATE INDEX IF NOT EXISTS ix_monthly_rows_entry_date ON monthly_order_rows (entry_date)"),
            ("ix_monthly_rows_is_deleted", "CREATE INDEX IF NOT EXISTS ix_monthly_rows_is_deleted ON monthly_order_rows (is_deleted)"),
            ("ix_excel_records_batch_id", "CREATE INDEX IF NOT EXISTS ix_excel_records_batch_id ON excel_records (batch_id)"),
            ("ix_excel_records_customer", "CREATE INDEX IF NOT EXISTS ix_excel_records_customer ON excel_records (customer)"),
            ("ix_excel_records_status", "CREATE INDEX IF NOT EXISTS ix_excel_records_status ON excel_records (status)"),
            ("ix_orders_factory_name", "CREATE INDEX IF NOT EXISTS ix_orders_factory_name ON orders (factory_name)"),
            ("ix_orders_assigned_employee", "CREATE INDEX IF NOT EXISTS ix_orders_assigned_employee ON orders (assigned_employee)"),
            ("ix_orders_status", "CREATE INDEX IF NOT EXISTS ix_orders_status ON orders (status)"),
        ]
        for idx_name, idx_sql in pg_index_migrations:
            if idx_name not in pg_indexes:
                _run_pg_ddl_isolated(idx_sql)

        if Vector is not None:
            try:
                if "embedding" not in pg_cols.get("photos", set()):
                    _run_pg_ddl_isolated(
                        f"ALTER TABLE photos ADD COLUMN IF NOT EXISTS embedding vector({int(VECTOR_DIM)})"
                    )
                if "photos_embedding_hnsw" not in pg_indexes:
                    _run_pg_ddl_isolated(
                        "CREATE INDEX IF NOT EXISTS photos_embedding_hnsw "
                        "ON photos USING hnsw (embedding vector_cosine_ops)"
                    )
            except Exception:
                # Do not crash backend startup if pgvector extension/HNSW privileges differ on managed Postgres.
                pass
    else:
        with engine.begin() as conn:
            model_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(models)")).fetchall()}
            if "ai_metadata_json" not in model_cols:
                conn.execute(text("ALTER TABLE models ADD COLUMN ai_metadata_json TEXT DEFAULT ''"))
            if "model_date" not in model_cols:
                conn.execute(text("ALTER TABLE models ADD COLUMN model_date TEXT DEFAULT ''"))
            if "remarks" not in model_cols:
                conn.execute(text("ALTER TABLE models ADD COLUMN remarks TEXT DEFAULT ''"))
            if "version" not in model_cols:
                conn.execute(text("ALTER TABLE models ADD COLUMN version INTEGER DEFAULT 1 NOT NULL"))
            if "updated_at" not in model_cols:
                conn.execute(text("ALTER TABLE models ADD COLUMN updated_at DATETIME"))
            mat_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(materials)")).fetchall()}
            if "remarks" not in mat_cols:
                conn.execute(text("ALTER TABLE materials ADD COLUMN remarks TEXT DEFAULT ''"))
            alloc_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(material_allocations)")).fetchall()}
            if "remarks" not in alloc_cols:
                conn.execute(text("ALTER TABLE material_allocations ADD COLUMN remarks TEXT DEFAULT ''"))
            cols = {row[1] for row in conn.execute(text("PRAGMA table_info(photos)")).fetchall()}
            if "sort_order" not in cols:
                conn.execute(text("ALTER TABLE photos ADD COLUMN sort_order INTEGER DEFAULT 0 NOT NULL"))
            if "cloudinary_public_id" not in cols:
                conn.execute(text("ALTER TABLE photos ADD COLUMN cloudinary_public_id TEXT DEFAULT ''"))
            if "image_sha256" not in cols:
                conn.execute(text("ALTER TABLE photos ADD COLUMN image_sha256 TEXT DEFAULT ''"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_models_category ON models (category)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_models_model_date ON models (model_date)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_models_created_at ON models (created_at)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_models_updated_at ON models (updated_at)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_photos_sort_order ON photos (sort_order)"))
            cost_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(costings)")).fetchall()}
            for cname, cdef in (
                ("minutes", "REAL DEFAULT 0 NOT NULL"),
                ("per_minute_rate", "REAL DEFAULT 0 NOT NULL"),
                ("labour_minutes", "REAL DEFAULT 0 NOT NULL"),
                ("labour_cost", "REAL DEFAULT 0 NOT NULL"),
                ("additional_charges", "REAL DEFAULT 0 NOT NULL"),
                ("subtotal_cost", "REAL DEFAULT 0 NOT NULL"),
                ("work_items_json", "TEXT DEFAULT '[]' NOT NULL"),
                ("version", "INTEGER DEFAULT 1 NOT NULL"),
            ):
                if cname not in cost_cols:
                    conn.execute(text(f"ALTER TABLE costings ADD COLUMN {cname} {cdef}"))
            sheet_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(monthly_order_sheets)")).fetchall()}
            for sname, sdef in (
                ("parent_sheet_id", "INTEGER"),
                ("record_type", "TEXT DEFAULT 'monthly' NOT NULL"),
                ("day", "INTEGER"),
                ("record_date", "TEXT DEFAULT ''"),
                ("columns_config_json", "TEXT DEFAULT '' NOT NULL"),
                ("version", "INTEGER DEFAULT 1 NOT NULL"),
                ("is_archived", "BOOLEAN DEFAULT 0 NOT NULL"),
                ("is_deleted", "BOOLEAN DEFAULT 0 NOT NULL"),
                ("deleted_at", "DATETIME"),
                ("deleted_by_uid", "TEXT DEFAULT ''"),
                ("deleted_by_name", "TEXT DEFAULT ''"),
            ):
                if sname not in sheet_cols:
                    conn.execute(text(f"ALTER TABLE monthly_order_sheets ADD COLUMN {sname} {sdef}"))
            row_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(monthly_order_rows)")).fetchall()}
            for rname, rdef in (
                ("entry_date", "TEXT DEFAULT ''"),
                ("version", "INTEGER DEFAULT 1 NOT NULL"),
                ("is_deleted", "BOOLEAN DEFAULT 0 NOT NULL"),
                ("deleted_at", "DATETIME"),
                ("deleted_by_uid", "TEXT DEFAULT ''"),
                ("deleted_by_name", "TEXT DEFAULT ''"),
            ):
                if rname not in row_cols:
                    conn.execute(text(f"ALTER TABLE monthly_order_rows ADD COLUMN {rname} {rdef}"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monthly_sheets_is_deleted ON monthly_order_sheets (is_deleted)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monthly_rows_entry_date ON monthly_order_rows (entry_date)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monthly_rows_is_deleted ON monthly_order_rows (is_deleted)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monthly_sheets_parent ON monthly_order_sheets (parent_sheet_id)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monthly_sheets_record_type ON monthly_order_sheets (record_type)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monthly_sheets_record_date ON monthly_order_sheets (record_date)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_monthly_sheets_day ON monthly_order_sheets (day)"))
            excel_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(excel_records)")).fetchall()}
            for col_name in excel_extra_cols:
                if col_name not in excel_cols:
                    default_val = "'{}'" if col_name == "dates_json" else "''"
                    conn.execute(text(f"ALTER TABLE excel_records ADD COLUMN {col_name} TEXT DEFAULT {default_val}"))
            if "remarks" not in excel_cols:
                conn.execute(text("ALTER TABLE excel_records ADD COLUMN remarks TEXT DEFAULT ''"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_batch_id ON excel_records (batch_id)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_customer ON excel_records (customer)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_status ON excel_records (status)"))
            order_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(orders)")).fetchall()}
            if "unit" not in order_cols:
                conn.execute(text("ALTER TABLE orders ADD COLUMN unit TEXT DEFAULT 'pcs' NOT NULL"))
            for oname, odef in (
                ("factory_name", "TEXT DEFAULT ''"),
                ("order_rate", "REAL DEFAULT 0 NOT NULL"),
                ("total_value", "REAL DEFAULT 0 NOT NULL"),
                ("expected_completion_date", "TEXT DEFAULT ''"),
                ("order_placed_by", "TEXT DEFAULT ''"),
                ("assigned_employee", "TEXT DEFAULT ''"),
                ("status", "TEXT DEFAULT 'Order Placed' NOT NULL"),
                ("remarks", "TEXT DEFAULT ''"),
                ("version", "INTEGER DEFAULT 1 NOT NULL"),
            ):
                if oname not in order_cols:
                    conn.execute(text(f"ALTER TABLE orders ADD COLUMN {oname} {odef}"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_orders_factory_name ON orders (factory_name)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_orders_assigned_employee ON orders (assigned_employee)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_orders_status ON orders (status)"))

    seed_default_users()
    seed_default_materials()
    seed_default_work_categories()
    consolidate_daily_sheets_to_monthly()


def consolidate_daily_sheets_to_monthly():
    """Migrate any legacy separate daily sheets into their parent Year -> Month folder without losing rows or dates."""
    import json

    db = SessionLocal()
    try:
        daily_sheets = (
            db.query(MonthlyOrderSheet)
            .filter(MonthlyOrderSheet.record_type == "daily")
            .order_by(MonthlyOrderSheet.year.asc(), MonthlyOrderSheet.month.asc(), MonthlyOrderSheet.day.asc())
            .all()
        )
        if not daily_sheets:
            # Still backfill entry_date for existing monthly rows lacking entry_date
            rows_missing_date = (
                db.query(MonthlyOrderRow)
                .filter((MonthlyOrderRow.entry_date.is_(None)) | (MonthlyOrderRow.entry_date == ""))
                .all()
            )
            changed = False
            for r in rows_missing_date:
                fallback = (r.order_date or "").strip() or (r.created_at.date().isoformat() if r.created_at else "")
                if fallback:
                    r.entry_date = fallback
                    changed = True
            if changed:
                db.commit()
            return

        month_names = [
            "", "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December",
        ]
        for ds in daily_sheets:
            parent = None
            if ds.parent_sheet_id:
                parent = (
                    db.query(MonthlyOrderSheet)
                    .filter(
                        MonthlyOrderSheet.id == ds.parent_sheet_id,
                        MonthlyOrderSheet.is_deleted.is_(False),
                    )
                    .one_or_none()
                )
            if parent is None:
                parent = (
                    db.query(MonthlyOrderSheet)
                    .filter(
                        MonthlyOrderSheet.year == ds.year,
                        MonthlyOrderSheet.month == ds.month,
                        MonthlyOrderSheet.record_type == "monthly",
                        MonthlyOrderSheet.is_deleted.is_(False),
                    )
                    .order_by(MonthlyOrderSheet.id.asc())
                    .first()
                )
            if parent is None:
                m_lbl = month_names[ds.month] if 1 <= ds.month <= 12 else str(ds.month)
                parent = MonthlyOrderSheet(
                    parent_sheet_id=None,
                    record_type="monthly",
                    year=ds.year,
                    month=ds.month,
                    day=None,
                    record_date="",
                    title=f"{m_lbl} {ds.year} Order Status",
                    custom_columns_json=ds.custom_columns_json or "[]",
                    notes="",
                    version=1,
                    created_by_uid=ds.created_by_uid or "",
                    created_by_name=ds.created_by_name or "",
                )
                db.add(parent)
                db.flush()

            # Merge custom columns from daily sheet into parent monthly sheet
            try:
                p_cols = json.loads(parent.custom_columns_json or "[]")
                if not isinstance(p_cols, list):
                    p_cols = []
            except Exception:
                p_cols = []
            try:
                d_cols = json.loads(ds.custom_columns_json or "[]")
                if not isinstance(d_cols, list):
                    d_cols = []
            except Exception:
                d_cols = []
            seen_keys = {str(c.get("key") or "") for c in p_cols if isinstance(c, dict)}
            merged_cols = list(p_cols)
            for c in d_cols:
                if isinstance(c, dict) and str(c.get("key") or "") and str(c.get("key") or "") not in seen_keys:
                    merged_cols.append(c)
                    seen_keys.add(str(c.get("key") or ""))
            if len(merged_cols) != len(p_cols):
                parent.custom_columns_json = json.dumps(merged_cols, ensure_ascii=False)

            # Reassign rows & sent entries to parent monthly folder, preserving actual entry_date
            default_date = (ds.record_date or "").strip()
            if not default_date and ds.day:
                default_date = f"{ds.year:04d}-{ds.month:02d}-{int(ds.day):02d}"
            rows = db.query(MonthlyOrderRow).filter(MonthlyOrderRow.sheet_id == ds.id).all()
            if rows:
                max_ord = (
                    db.query(MonthlyOrderRow.row_order)
                    .filter(MonthlyOrderRow.sheet_id == parent.id)
                    .order_by(MonthlyOrderRow.row_order.desc())
                    .first()
                )
                next_ord = (int(max_ord[0]) if max_ord and max_ord[0] is not None else 0) + 1
                for r in rows:
                    r.sheet_id = parent.id
                    r.row_order = next_ord
                    next_ord += 1
                    if not (r.entry_date or "").strip():
                        r.entry_date = default_date or (r.order_date or "").strip()
                    db.query(MonthlyRowSentEntry).filter(MonthlyRowSentEntry.row_id == r.id).update(
                        {MonthlyRowSentEntry.sheet_id: parent.id}, synchronize_session=False
                    )
            if (ds.notes or "").strip():
                parent.notes = "\n".join(x for x in [(parent.notes or "").strip(), f"[{default_date or ds.title}] {ds.notes.strip()}"] if x)
            db.delete(ds)
        db.commit()
    except Exception:
        db.rollback()
    finally:
        db.close()


DEFAULT_WORK_CATEGORY_TREE = [
    {
        "name": "3D, Floral, Motifs & Appliqué Work",
        "code": "3D-FLORAL-MOTIF",
        "description": "Hierarchical embroidery category for 3D floral, appliqué, stumpwork, and motif work.",
        "subcategories": [
            {
                "name": "3D Floral Work",
                "code": "3D-FLORAL",
                "work_types": [
                    "3D Appliqué Work",
                    "Fabric Appliqué",
                    "Organza Appliqué",
                    "Net Appliqué",
                    "Velvet Appliqué",
                    "Lace Appliqué",
                    "Satin Flower Work",
                    "Chiffon Petal Work",
                    "Organza Petal Work",
                    "Ribbon Work",
                    "3D Ribbon Embroidery",
                    "Stumpwork",
                    "Raised Embroidery",
                    "Sculpted Embroidery",
                ],
            },
            {
                "name": "Motif Work",
                "code": "MOTIF-WORK",
                "work_types": [
                    "Patchwork",
                    "Embroidered Patches",
                    "Appliqué Motifs",
                    "Botanical Motifs",
                    "Animal & Creature Motifs",
                    "Dragon / Lion Motif Work",
                    "Butterfly Motif Work",
                    "Architectural / Pagoda Motif Work",
                    "Vase / Floral Spray Motif Work",
                ],
            },
        ],
    },
    {
        "name": "Traditional & Hand Embroidery",
        "code": "TRAD-HAND",
        "description": "Classic Indian bridal, zardozi, resham, bead, and mirror embroidery categories.",
        "subcategories": [
            {
                "name": "Core Embroidery",
                "code": "CORE-EMB",
                "work_types": [
                    "Bridal embroidery",
                    "Zardozi",
                    "Mirror work",
                    "Thread work",
                    "Bead work",
                    "Metal craft",
                    "Block print",
                ],
            },
        ],
    },
]


def seed_default_work_categories():
    db = SessionLocal()
    try:
        existing_main = {
            (r.name.lower(), r.level, r.parent_id): r
            for r in db.query(WorkCategory).all()
        }

        def _ensure(name: str, level: str, parent_id: int | None, code: str = "", description: str = "", sort_order: int = 0) -> WorkCategory:
            key = (name.lower(), level, parent_id)
            found = existing_main.get(key)
            if found is not None:
                return found
            obj = WorkCategory(
                name=name,
                level=level,
                parent_id=parent_id,
                code=code,
                description=description,
                sort_order=sort_order,
                is_active=True,
                is_system=True,
            )
            db.add(obj)
            db.flush()
            existing_main[key] = obj
            return obj

        for m_idx, main_def in enumerate(DEFAULT_WORK_CATEGORY_TREE):
            main_obj = _ensure(
                main_def["name"],
                "main",
                None,
                code=main_def.get("code", ""),
                description=main_def.get("description", ""),
                sort_order=m_idx + 1,
            )
            for s_idx, sub_def in enumerate(main_def.get("subcategories", [])):
                sub_obj = _ensure(
                    sub_def["name"],
                    "subcategory",
                    main_obj.id,
                    code=sub_def.get("code", ""),
                    sort_order=s_idx + 1,
                )
                for w_idx, wt_name in enumerate(sub_def.get("work_types", [])):
                    _ensure(
                        wt_name,
                        "work_type",
                        sub_obj.id,
                        sort_order=w_idx + 1,
                    )
        db.commit()
    finally:
        db.close()


def seed_default_materials():
    db = SessionLocal()
    try:
        if db.query(MaterialItem.id).first() is not None:
            return
        starter = [
            ("MAT-101", "Antique gold zari thread", "Thread", "reels", 45.0, 15.0, 180.0, "High-sheen kasab zari"),
            ("MAT-102", "Silk resham thread (ivory)", "Thread", "spools", 18.0, 20.0, 110.0, "Below reorder level"),
            ("MAT-103", "Glass mirror discs 12mm", "Mirror & Glass", "pcs", 1200.0, 300.0, 1.5, "Round bevel-cut mirrors"),
            ("MAT-104", "Copper matte sequins 4mm", "Sequins", "packs", 12.0, 10.0, 95.0, "Cup sequins"),
            ("MAT-105", "Crimson silk velvet", "Fabric", "m", 28.0, 10.0, 620.0, "44-inch heavy velvet"),
            ("MAT-106", "Freshwater seed pearls", "Beads", "strands", 0.0, 12.0, 140.0, "Out of stock — reorder required"),
        ]
        for code, name, cat, unit, stock_qty, reorder_level, unit_cost, notes in starter:
            db.add(
                MaterialItem(
                    code=code,
                    name=name,
                    category=cat,
                    unit=unit,
                    stock_qty=stock_qty,
                    reorder_level=reorder_level,
                    unit_cost=unit_cost,
                    notes=notes,
                )
            )
        db.commit()
    finally:
        db.close()


def seed_default_users():
    from .security import hash_password

    default_pw = os.getenv("BOOTSTRAP_DEFAULT_PASSWORD", "Yindu@2026")
    db = SessionLocal()
    try:
        pw_hash = hash_password(default_pw)
        if db.query(User.id).first() is None:
            initial_users = [
                ("u-owner", "afzal", "Afzal", "AF", "owner", "Owner & Super Admin", "owner"),
                ("u-admin", "vikram", "Vikram Shah", "VS", "admin", "Admin / Operations", "blue"),
                ("u-anita", "anita", "Anita Verma", "AV", "employee", "Embroidery artisan", "rose"),
                ("u-karan", "karan", "Karan Patel", "KP", "employee", "Mirror-work artisan", "blue"),
                ("u-meena", "meena", "Meena Nair", "MN", "employee", "Applique artisan", "sage"),
            ]
            for uid, username, name, initials, role, designation, tint in initial_users:
                db.add(
                    User(
                        uid=uid,
                        username=username,
                        name=name,
                        initials=initials,
                        role=role,
                        designation=designation,
                        tint=tint,
                        password_hash=pw_hash,
                        must_change_password=True,
                        active=True,
                    )
                )
            db.flush()

        # Ensure requested department heads exist without altering existing accounts or Afzal's owner role/password
        required_staff = [
            ("u-arshad", "arshad", "Arshad", "AR", "sample_head", "Sample Department Head", "gold"),
            ("u-aarti", "aarti", "Aarti Madam", "AM", "order_manager", "Order Management", "rose"),
            ("u-sikandar", "sikandar", "Sikandar", "SK", "accounts_head", "Accounts Head", "blue"),
            ("u-simran", "simran", "Simran", "SM", "client_dispatch", "Client Dispatch", "sage"),
        ]
        existing_usernames = {u[0].lower() for u in db.query(User.username).all()}
        existing_uids = {u[0] for u in db.query(User.uid).all()}
        for uid, username, name, initials, role, designation, tint in required_staff:
            if username.lower() in existing_usernames or uid in existing_uids:
                continue
            db.add(
                User(
                    uid=uid,
                    username=username,
                    name=name,
                    initials=initials,
                    role=role,
                    designation=designation,
                    tint=tint,
                    password_hash=pw_hash,
                    must_change_password=True,
                    active=True,
                )
            )
        db.commit()
    finally:
        db.close()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
