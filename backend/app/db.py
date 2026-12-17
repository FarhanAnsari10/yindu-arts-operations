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

connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_pre_ping=True)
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
    category = Column(Text, default="")
    maker = Column(Text, default="")
    material = Column(Text, default="")
    cost = Column(Float, default=0)
    description = Column(Text, default="")
    ai_metadata_json = Column(Text, default="")
    qr_id = Column(Text, unique=True, nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class Photo(Base):
    __tablename__ = "photos"
    id = Column(Integer, primary_key=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="CASCADE"), index=True, nullable=False)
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


def init_db():
    if IS_POSTGRES:
        try:
            with engine.begin() as conn:
                conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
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
    with engine.begin() as conn:
        if IS_POSTGRES:
            conn.execute(text("ALTER TABLE models ADD COLUMN IF NOT EXISTS ai_metadata_json TEXT DEFAULT ''"))
            conn.execute(text("ALTER TABLE photos ADD COLUMN IF NOT EXISTS cloudinary_public_id TEXT DEFAULT ''"))
            conn.execute(text("ALTER TABLE photos ADD COLUMN IF NOT EXISTS image_sha256 TEXT DEFAULT ''"))
            for col_name in excel_extra_cols:
                default_val = "'{}'" if col_name == "dates_json" else "''"
                conn.execute(text(f"ALTER TABLE excel_records ADD COLUMN IF NOT EXISTS {col_name} TEXT DEFAULT {default_val}"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_batch_id ON excel_records (batch_id)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_customer ON excel_records (customer)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_status ON excel_records (status)"))
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            if Vector is not None:
                conn.execute(
                    text(
                        "CREATE INDEX IF NOT EXISTS photos_embedding_hnsw "
                        "ON photos USING hnsw (embedding vector_cosine_ops)"
                    )
                )
        else:
            model_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(models)")).fetchall()}
            if "ai_metadata_json" not in model_cols:
                conn.execute(text("ALTER TABLE models ADD COLUMN ai_metadata_json TEXT DEFAULT ''"))
            cols = {row[1] for row in conn.execute(text("PRAGMA table_info(photos)")).fetchall()}
            if "cloudinary_public_id" not in cols:
                conn.execute(text("ALTER TABLE photos ADD COLUMN cloudinary_public_id TEXT DEFAULT ''"))
            if "image_sha256" not in cols:
                conn.execute(text("ALTER TABLE photos ADD COLUMN image_sha256 TEXT DEFAULT ''"))
            excel_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(excel_records)")).fetchall()}
            for col_name in excel_extra_cols:
                if col_name not in excel_cols:
                    default_val = "'{}'" if col_name == "dates_json" else "''"
                    conn.execute(text(f"ALTER TABLE excel_records ADD COLUMN {col_name} TEXT DEFAULT {default_val}"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_batch_id ON excel_records (batch_id)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_customer ON excel_records (customer)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_excel_records_status ON excel_records (status)"))

    seed_default_users()


def seed_default_users():
    from .security import hash_password

    default_pw = os.getenv("BOOTSTRAP_DEFAULT_PASSWORD", "Yindu@2026")
    db = SessionLocal()
    try:
        if db.query(User.id).first() is not None:
            return
        pw_hash = hash_password(default_pw)
        initial_users = [
            ("u-owner", "afzal", "Afzal", "AF", "owner", "Owner", "owner"),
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
        db.commit()
    finally:
        db.close()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
