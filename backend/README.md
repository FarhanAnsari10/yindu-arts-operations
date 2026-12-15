# Yindu Arts Ygr ERP backend

FastAPI service for the production path: model catalogue, image storage, QR lookup, DINOv2 visual similarity, and Excel records.

## AI engine

- Primary: **DINOv2** (`facebook/dinov2-small`, 384-dim) through HuggingFace Transformers.
- Optional: OpenCLIP when `AI_ENGINE=openclip` and `open-clip-torch` is installed.
- Always-available fallback: deterministic Pillow perceptual embedding, labelled `pillow-fallback` in API responses. The API remains usable without Torch/Transformers, but production search quality should use DINOv2.

Embeddings are generated once per photo and stored in PostgreSQL. On PostgreSQL + pgvector they are mirrored into `vector(384)` with an HNSW cosine index; SQLite local runs keep JSON vectors and compute cosine in Python.

## Local run (lightweight, no Torch/GPU)

From this `backend/` directory:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:DATABASE_URL = "sqlite:///./yindu.db"
$env:STORAGE_DIR = "storage"
$env:APP_URL = "http://127.0.0.1:5173"
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Then open:

- API health: http://127.0.0.1:8000/health
- Interactive docs: http://127.0.0.1:8000/docs

Uploaded originals and 480px thumbnails are stored under `storage/photos/<model_no>/`, served locally under `/storage/...`.

## Docker run (PostgreSQL + pgvector + DINOv2 dependencies)

```powershell
docker compose up --build
```

This starts PostgreSQL with pgvector on port 5432 and the API on port 8000. The first DINOv2 inference downloads the pretrained model once. No model training or paid AI API is required.

Set `API_KEY` before exposing the service beyond a trusted local network. When set, clients must send `X-API-Key: <key>` or `Authorization: Bearer <key>` to `/api/...` routes.

## Main endpoints

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/health` | Service, database, storage, and AI-engine status |
| `POST` | `/api/models` | Create a model with one or more photos; duplicate model numbers/QR IDs return `409` |
| `GET` | `/api/models?q=&category=&maker=` | Paginated catalogue search |
| `GET` | `/api/models/{model_no}` | Authenticated QR deep-link target |
| `POST` | `/api/models/{model_no}/photos` | Append photos to an existing model |
| `GET` | `/api/photos` | List/index photo status |
| `POST` | `/api/photos/index` | Generate missing embeddings, or all embeddings with `{"force": true}` |
| `POST` | `/api/search/image` | Upload a query image and get cosine-ranked matches |
| `GET` | `/api/rag/status` | LangChain MultiVectorRetriever status (ChromaDB, FAISS, OpenCLIP, Gemini, Grok) |
| `POST` | `/api/ai/extract-metadata` | Extract structured craft/material metadata from an image using Gemini or Grok Vision |
| `POST` | `/api/rag/index` | Index models into LangChain MultiVectorRetriever (ChromaDB or FAISS) |
| `POST` | `/api/rag/search` | Hybrid MultiVector search (image + text) across OpenCLIP & `gemini-embedding-001` |
| `GET` | `/api/qr/{qr_id}` | Resolve a scanned QR ID or model number |
| `GET` | `/api/models/{model_no}/qr.png` | Download the generated QR PNG |
| `POST` | `/api/excel/import?skip_duplicates=true` | Import every worksheet; report duplicates, unmatched model numbers, and empty rows |
| `POST` | `/api/catalogue/import-excel` | Import a model photo `.xlsx` workbook (extracts embedded images anchored to model rows) |
| `GET` | `/api/excel/records?field=order_date&from=YYYY-MM-DD&to=YYYY-MM-DD` | Exact or inclusive date-range search across recognised date columns |
| `GET` | `/api/excel/export` | Download filtered Excel records |

## Environment

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./yindu.db` | Use PostgreSQL URL in production |
| `VECTOR_DIM` | `384` | Must match the active embedding engine (DINOv2-small = 384) |
| `AI_ENGINE` | `dinov2` | `dinov2` or `openclip` |
| `DINOV2_MODEL` | `facebook/dinov2-small` | Pretrained model ID |
| `AI_ALLOW_OPENCLIP_FALLBACK` | unset | Set `1` to try OpenCLIP after DINOv2 failures |
| `STORAGE_DIR` | `storage` | Local image storage root |
| `APP_URL` | `http://127.0.0.1:5173` | Frontend base used in QR payloads |
| `API_KEY` | unset | Shared-secret protection for `/api/...` routes |
| `EMBED_ON_UPLOAD` | `true` | Embed photos during upload/index |
| `CLOUDINARY_URL` | unset | Optional (`cloudinary://key:secret@cloud`) — stores photos on Cloudinary CDN instead of local disk |
| `CLOUDINARY_FOLDER` | `yindu-arts/models` | Cloudinary folder prefix when `CLOUDINARY_URL` is configured |
| `GEMINI_API_KEY` | unset | Google AI Studio key for Gemini Vision metadata + `gemini-embedding-001` |
| `XAI_API_KEY` | unset | Optional xAI Grok API key for testing Vision metadata extraction |
| `METADATA_LLM` | `gemini` | `gemini`, `grok`, or `auto` |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-001` | Gemini text/metadata embedding model |
| `VECTOR_STORE` | `chroma` | LangChain vector store (`chroma` or `faiss`) |

## Bulk-import Excel model photo workbooks

```bash
cd backend
python import_excels.py ../excel
```
