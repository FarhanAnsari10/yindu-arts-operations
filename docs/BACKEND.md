# YINDU ARTS YGR — Backend Architecture (Production Path)

The current app runs fully local (browser storage + inbuilt AI engine chain: CLIP ViT-B/32 → DINOv2 Small) at ₹0. This document is the
production design implemented by the FastAPI service in `backend/`: same entities, same
permission rules, with DINOv2's 384-dim embeddings stored in PostgreSQL/pgvector. Move to the hosted stack when measured load requires it.

## Stack (free-first)
- API: Python + FastAPI (`backend/` service)
- DB: PostgreSQL 16 + pgvector (`vector(384)` for DINOv2-small)
- AI: pretrained DINOv2 (`facebook/dinov2-small`) — **no training, no paid API**; OpenCLIP is an optional configured alternative/fallback, and a labelled Pillow perceptual fallback keeps the API usable if Torch is unavailable
- Excel: OpenPyXL (server-side mirror of the in-browser SheetJS importer)
- Images: Pillow thumbnails (480px) + local disk/S3-compatible storage later
- QR: `qrcode` (server) — payload `YINDUARTS|<qr_id>|<model_no>|<app-url>/#/model/<model_no>`
- Auth: hashed passwords (argon2) + JWT; roles enforced **in the backend** (owner/admin/employee)

## Schema (core tables)

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL, email TEXT UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','employee')),
  active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT now());

CREATE TABLE models (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_no TEXT NOT NULL UNIQUE,            -- e.g. YN-4821, unique (enforced)
  name TEXT NOT NULL, category TEXT, maker TEXT, material TEXT,
  cost NUMERIC(12,2) DEFAULT 0, description TEXT,
  qr_id TEXT NOT NULL UNIQUE,               -- generated once, duplicate-proof
  created_at TIMESTAMPTZ DEFAULT now());

CREATE TABLE photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id UUID NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,                -- local path / object key
  thumb_key TEXT NOT NULL,
  embedding vector(384),                    -- DINOv2-small, generated ONCE at upload/index time
  created_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX photos_embedding_idx ON photos USING hnsw (embedding vector_cosine_ops);
CREATE INDEX photos_model_idx ON photos(model_id);

CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,                -- OD-2084
  model_id UUID REFERENCES models(id),
  item TEXT, customer TEXT, location TEXT,
  required_qty INT NOT NULL CHECK (required_qty > 0),
  order_date DATE NOT NULL, notes TEXT, created_at TIMESTAMPTZ DEFAULT now());

CREATE TABLE dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  qty INT NOT NULL CHECK (qty > 0), dispatch_date DATE NOT NULL,
  recorded_by UUID REFERENCES users(id), note TEXT, created_at TIMESTAMPTZ DEFAULT now());
-- DB trigger or API check: SUM(dispatches.qty) <= orders.required_qty

CREATE TABLE allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,                -- AL-1042
  requested_by UUID NOT NULL REFERENCES users(id),
  material TEXT NOT NULL, qty TEXT NOT NULL, model_no TEXT, note TEXT,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected')),
  decided_by UUID REFERENCES users(id), decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now());
-- API rule: decided_by != requested_by AND role(decided_by) = 'owner'

CREATE TABLE allocation_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_id UUID NOT NULL REFERENCES allocations(id) ON DELETE CASCADE,
  event TEXT NOT NULL, by_user UUID REFERENCES users(id), note TEXT,
  at TIMESTAMPTZ DEFAULT now());

CREATE TABLE excel_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_file TEXT NOT NULL, sheet TEXT NOT NULL, excel_row INT NOT NULL,
  model_no TEXT, design_name TEXT, customer TEXT, material TEXT,
  qty NUMERIC, status TEXT,
  order_date DATE, dispatch_date DATE,
  raw JSONB NOT NULL,                       -- original columns preserved verbatim
  created_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX excel_dates_idx ON excel_records(order_date, dispatch_date);
CREATE INDEX excel_model_idx ON excel_records(model_no);

CREATE TABLE activity_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id), action TEXT NOT NULL, detail TEXT,
  at TIMESTAMPTZ DEFAULT now());
```

## API (FastAPI) — mirrors current frontend actions

| Method | Endpoint | Notes |
|---|---|---|
| POST | `/auth/login` | returns JWT; role embedded |
| GET/POST | `/models` | bulk photo upload; duplicate `model_no`/`qr_id` → 409 |
| GET | `/models?search=&category=&maker=` | paginated + indexed search |
| GET | `/models/{model_no}` | QR deep-link target (authenticated) |
| POST | `/photos/index` | background: embed (DINOv2) + thumbnail (Pillow), store `vector(384)` once |
| POST | `/search/image` | upload/query photo → cosine top-k via pgvector `ORDER BY embedding <=> $1` |
| POST | `/excel/import` | multi-sheet parse (Pandas/OpenPyXL), alias mapping, duplicate + unmatched reports, preserves sheet/row |
| GET | `/excel/records?field=&from=&to=&exact=` | inclusive ranges; `field` = any recognised date column |
| GET | `/excel/export` | filtered records → .xlsx |
| GET/POST | `/orders`, `/orders/{id}/dispatches` | dispatch qty validated against pending |
| POST | `/allocations`, `/allocations/{id}/decision` | owner-only, not own request; writes history + activity |
| GET/POST | `/users` (owner) | role management |
| GET | `/reports/*`, `/activity-log` | Excel exports |

## Scale plan (100 → 100,000 photos)
1. Test progressively: 100 / 1,000 / 10,000 / 50,000 / 100,000 photos.
2. Measure: embed throughput (img/s), storage/photo (original + thumb + 384-float vector ≈ 1.5 KB),
   p50/p95 search latency, import time per 10k rows, concurrent-user behaviour.
3. Indexes above (HNSW cosine) + pagination + thumbnails keep search sub-second well past 10k;
   shard embedding job with a worker queue (RQ/Celery on the same free host) beyond that.
4. Buy hosting only when these measurements show the local box is the bottleneck (₹0 until then).

## Security checklist
- Passwords hashed (argon2), JWT expiry, role checks server-side on every route.
- Allocation self-approval blocked in API **and** DB check; quantity ceilings in DB/API.
- Uploads validated (magic bytes), served via thumbnails; originals never public.
- Activity log is append-only; backups tested by restore drill.
- This browser build is a demo cache — do not store the only copy of company data in localStorage.
