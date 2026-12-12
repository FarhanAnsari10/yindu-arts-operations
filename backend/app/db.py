"""Database layer. PostgreSQL + pgvector in production; SQLite for zero-config local runs.

Embeddings are always stored as JSON (portable). On PostgreSQL a pgvector
`embedding` column mirrors the vector and an HNSW cosine index serves search;
on SQLite cosine is computed in Python over the JSON vectors.
"""
import os
from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, Text, create_engine, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./yindu.db")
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
    qr_id = Column(Text, unique=True, nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), default=_utcnow)


class Photo(Base):
    __tablename__ = "photos"
    id = Column(Integer, primary_key=True)
    model_id = Column(Integer, ForeignKey("models.id", ondelete="CASCADE"), index=True, nullable=False)
    storage_path = Column(Text, nullable=False)
    thumb_path = Column(Text, default="")
    embedding_json = Column(Text, default="")  # JSON list[float], portable store
    embedding_engine = Column(Text, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow)

    if IS_POSTGRES and Vector is not None:
        embedding = Column(Vector(VECTOR_DIM), nullable=True)


class ExcelRecord(Base):
    __tablename__ = "excel_records"
    id = Column(Integer, primary_key=True)
    source_file = Column(Text, nullable=False)
    sheet = Column(Text, nullable=False)
    excel_row = Column(Integer, nullable=False)
    model_no = Column(Text, default="", index=True)
    order_date = Column(Text, default="", index=True)     # ISO YYYY-MM-DD when recognisable
    dispatch_date = Column(Text, default="", index=True)  # ISO YYYY-MM-DD when recognisable
    payload_json = Column(Text, nullable=False)           # raw row, preserved verbatim
    created_at = Column(DateTime(timezone=True), default=_utcnow)


def init_db():
    Base.metadata.create_all(bind=engine)
    if IS_POSTGRES:
        with engine.begin() as conn:
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            if Vector is not None:
                conn.execute(
                    text(
                        "CREATE INDEX IF NOT EXISTS photos_embedding_hnsw "
                        "ON photos USING hnsw (embedding vector_cosine_ops)"
                    )
                )


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
