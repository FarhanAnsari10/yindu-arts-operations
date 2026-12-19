"""LangChain MultiVectorRetriever + Vision LLM metadata extraction for Yindu Arts Ygr.

Supports:
- Vision LLM metadata extraction: Gemini (GEMINI_API_KEY) & Grok (XAI_API_KEY)
- Embedding models: OpenCLIP (visual pixel similarity) & gemini-embedding-001 (semantic metadata)
- Vector stores via LangChain: ChromaDB (default, persistent CRUD + filtering) & FAISS (benchmark/test)
- MultiVectorRetriever: links child photo vectors & LLM metadata chunks back to parent models (doc_id = model_no)
"""
from __future__ import annotations

import base64
import hashlib
import importlib.util
import io
import json
import os
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Sequence

import numpy as np
from dotenv import load_dotenv
from PIL import Image

from . import ai
from .storage import open_stored_image

BACKEND_DIR = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND_DIR / ".env", override=False)

CATEGORIES = [
    "Bridal embroidery",
    "Zardozi",
    "Mirror work",
    "Organza appliqué",
    "Thread work",
    "Metal craft",
    "Bead work",
    "Block print",
    "Catalogue",
]

METADATA_PROMPT = f"""You are cataloguing handmade Indian textiles, embroidery, and craft pieces for Yindu Arts Ygr.
Analyze this product photograph and extract concise, accurate catalogue metadata.
Focus FIRST on the primary silhouette/subject (e.g. rearing horse, peacock, elephant, lotus flower, butterfly, paisley border, round medallion), separate from secondary fill textures inside it.
Return ONLY valid JSON with these exact keys:
{{
  "name": "Short descriptive title (3-6 words, naming the primary subject first)",
  "subject": "Primary silhouette or main object (e.g. rearing horse, peacock, floral spray, paisley border, elephant)",
  "shape_layout": "Overall form (e.g. animal silhouette cutout, symmetric floral motif, linear border trim, circular medallion)",
  "category": "One of: {', '.join(CATEGORIES)}",
  "material": "Likely base fabric/material and embellishments (e.g. Antique zari thread on silk)",
  "work_type": "Craft technique (e.g. Zardozi dabka, Sheesha mirror work, Resham embroidery)",
  "colors": ["primary color", "secondary color"],
  "motifs": ["primary subject first, then secondary motifs like floral, paisley, butterfly"],
  "description": "2-sentence rich visual description covering main subject/silhouette first, then pattern layout, stitch density, and finish.",
  "tags": ["5-8 searchable craft/style keywords including primary subject"]
}}"""

_IMG_FILE_PREFIX = "imgfile://"
_IMG_B64_PREFIX = "imgb64://"
_IMG_CROP_PREFIX = "imgcrop://"
_rag_lock = threading.Lock()
_cache_lock = threading.Lock()
_openclip_bundle = None
_gemini_emb_singleton = None
_genai_client_singleton = None
_docstore_cache: dict[str, Any] = {"path": None, "mtime_ns": -1, "store": None, "checked_at": 0.0}
_pg_docstore_version = 0
_vs_cache: dict[tuple[str, str], Any] = {}
_hot_matrix_cache: dict[str, dict[str, Any]] = {}
_sha256_cache: dict[str, Any] = {"checked_at": 0.0, "version": 0, "map": {}}
_CACHE_TTL_SECONDS = float(os.getenv("RAG_CACHE_TTL_SECONDS", "20"))
_openclip_text_cache: OrderedDict[str, list[float]] = OrderedDict()
_gemini_text_cache: OrderedDict[str, list[float]] = OrderedDict()
_img_vec_cache: OrderedDict[str, dict[str, list[float]]] = OrderedDict()
_img_meta_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
_query_analysis_cache: OrderedDict[tuple[str, bool], dict[str, Any]] = OrderedDict()
_rerank_cache: OrderedDict[str, dict[str, dict[str, Any]]] = OrderedDict()
_job_lock = threading.Lock()
_index_job: dict[str, Any] = {
    "running": False,
    "cancelled": False,
    "phase": "idle",
    "vector_store": "chroma",
    "total": 0,
    "processed": 0,
    "extracted": 0,
    "dinov2_indexed": 0,
    "visual_vectors_added": 0,
    "metadata_vectors_added": 0,
    "errors": [],
    "started_at": None,
    "finished_at": None,
    "last_model_no": "",
}

SEARCH_PRESETS: dict[str, dict[str, float]] = {
    "balanced": {"dinov2": 0.34, "openclip": 0.30, "metadata": 0.24, "lexical": 0.12},
    "exact": {"dinov2": 0.56, "openclip": 0.32, "metadata": 0.06, "lexical": 0.06},
    "semantic": {"dinov2": 0.14, "openclip": 0.28, "metadata": 0.42, "lexical": 0.16},
}

IMAGE_ONLY_PRESETS: dict[str, dict[str, float]] = {
    "balanced": {"dinov2": 0.48, "openclip": 0.42, "metadata": 0.06, "lexical": 0.04},
    "exact": {"dinov2": 0.64, "openclip": 0.32, "metadata": 0.02, "lexical": 0.02},
    "semantic": {"dinov2": 0.28, "openclip": 0.40, "metadata": 0.22, "lexical": 0.10},
}

CRAFT_SYNONYMS: dict[str, list[str]] = {
    "sheesha": ["mirror work", "abhla", "shisha"],
    "shisha": ["mirror work", "sheesha", "abhla"],
    "mirror": ["sheesha", "shisha", "mirror work"],
    "dabka": ["zardozi", "zari", "metallic thread"],
    "zardozi": ["dabka", "zari", "kora", "nakshi"],
    "zari": ["zardozi", "metallic", "gold thread", "kasab"],
    "kasab": ["zari", "zardozi", "metallic thread"],
    "resham": ["thread work", "silk thread", "embroidery"],
    "moti": ["bead work", "pearl", "beads"],
    "bead": ["moti", "katdana", "bead work", "beads"],
    "katdana": ["bead work", "cutdana", "beads", "bugle beads"],
    "sitara": ["sequin", "sequins", "chamki"],
    "sequin": ["sitara", "chamki", "shimmer"],
    "gota": ["gota patti", "ribbon", "metallic lace"],
    "booti": ["floral", "buti", "motif", "small motif"],
    "buti": ["booti", "floral", "motif"],
    "jaal": ["trellis", "allover", "net pattern", "lattice"],
    "kundan": ["stone", "jewel", "crystal", "kundan"],
    "aari": ["chain stitch", "thread work"],
    "bridal": ["lehenga", "heavy", "wedding", "bridal embroidery"],
    "applique": ["organza appliqué", "patch", "cutwork"],
}


def _lru_get(cache: OrderedDict, key: Any):
    with _cache_lock:
        val = cache.get(key)
        if val is not None:
            cache.move_to_end(key)
        return val


def _lru_set(cache: OrderedDict, key: Any, val: Any, maxsize: int = 256) -> None:
    with _cache_lock:
        cache[key] = val
        cache.move_to_end(key)
        while len(cache) > maxsize:
            cache.popitem(last=False)


def _gemini_generate_json(model_name: str, contents: list[Any], *, temperature: float = 0.1, minimal_thinking: bool = True):
    from google.genai import types

    client = _get_genai_client()
    cfg_kwargs: dict[str, Any] = {
        "temperature": temperature,
        "response_mime_type": "application/json",
    }
    if minimal_thinking:
        try:
            cfg_kwargs["thinking_config"] = types.ThinkingConfig(thinking_level="MINIMAL")
            return client.models.generate_content(
                model=model_name,
                contents=contents,
                config=types.GenerateContentConfig(**cfg_kwargs),
            )
        except Exception:
            cfg_kwargs.pop("thinking_config", None)
    return client.models.generate_content(
        model=model_name,
        contents=contents,
        config=types.GenerateContentConfig(**cfg_kwargs),
    )


def _get_genai_client():
    global _genai_client_singleton
    if _genai_client_singleton is not None:
        return _genai_client_singleton
    gemini_key = _env("GEMINI_API_KEY")
    if not gemini_key:
        raise ValueError("GEMINI_API_KEY is not set in backend/.env")
    with _rag_lock:
        if _genai_client_singleton is None:
            from google import genai
            from google.genai import types

            # Fail fast on transient 503/429/timeouts so our model fallback switches immediately.
            http_opts = types.HttpOptions(
                timeout=12_000,
                retry_options=types.HttpRetryOptions(attempts=1),
            )
            _genai_client_singleton = genai.Client(api_key=gemini_key, http_options=http_opts)
    return _genai_client_singleton


def _env(key: str, default: str = "") -> str:
    return os.getenv(key, default).strip()


def _resolve_path(raw: str, default_rel: str) -> Path:
    p = Path(raw or default_rel).expanduser()
    if not p.is_absolute():
        p = (BACKEND_DIR / p).resolve()
    return p


def _chroma_available() -> bool:
    try:
        import langchain_chroma  # noqa: F401
        return True
    except Exception:
        return False


def _active_store_type(requested: str | None = None) -> str:
    env_store = _env("VECTOR_STORE", "chroma").strip().lower()
    if env_store in {"pgvector", "postgres", "postgresql", "supabase", "db"}:
        env_store = "pgvector"
    req = (requested or "").strip().lower()
    if req in {"pgvector", "postgres", "postgresql", "supabase", "db"}:
        return "pgvector"
    if req == "faiss":
        return "faiss"
    if env_store == "pgvector" and req in {"", "chroma"}:
        return "pgvector"
    chosen = req or env_store or "chroma"
    if chosen == "chroma" and not _chroma_available():
        return "pgvector"
    return chosen


class _SimpleDocument:
    def __init__(self, page_content: str = "", metadata: dict[str, Any] | None = None):
        self.page_content = page_content
        self.metadata = dict(metadata or {})


class _SimpleEmbeddings:
    def embed_documents(self, texts: list[str]) -> list[list[float]]:  # pragma: no cover
        raise NotImplementedError

    def embed_query(self, text: str) -> list[float]:  # pragma: no cover
        raise NotImplementedError


class _SimpleInMemoryStore:
    def __init__(self):
        self.store: dict[str, Any] = {}

    def mset(self, key_value_pairs: Sequence[tuple[str, Any]]) -> None:
        for k, v in key_value_pairs:
            self.store[k] = v

    def mget(self, keys: Sequence[str]) -> list[Any]:
        return [self.store.get(k) for k in keys]

    def mdelete(self, keys: Sequence[str]) -> None:
        for k in keys:
            self.store.pop(k, None)


class _SimpleMultiVectorRetriever:
    def __init__(self, vectorstore=None, docstore=None, id_key: str = "doc_id"):
        self.vectorstore = vectorstore
        self.docstore = docstore
        self.id_key = id_key


def _import_langchain():
    """Import LangChain primitives, falling back to lightweight in-process equivalents."""
    try:
        from langchain_core.documents import Document
        from langchain_core.embeddings import Embeddings

        try:
            from langchain.retrievers.multi_vector import MultiVectorRetriever
        except ImportError:
            from langchain_classic.retrievers.multi_vector import MultiVectorRetriever

        try:
            from langchain_core.stores import InMemoryStore
        except ImportError:
            from langchain.storage import InMemoryStore

        return Document, Embeddings, MultiVectorRetriever, InMemoryStore
    except Exception:
        return _SimpleDocument, _SimpleEmbeddings, _SimpleMultiVectorRetriever, _SimpleInMemoryStore


def _parse_json_object(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        text = text[start : end + 1]
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("LLM did not return a JSON object")
    return {
        "name": str(data.get("name") or "").strip(),
        "subject": str(data.get("subject") or "").strip(),
        "shape_layout": str(data.get("shape_layout") or "").strip(),
        "category": str(data.get("category") or "Catalogue").strip(),
        "material": str(data.get("material") or "").strip(),
        "work_type": str(data.get("work_type") or "").strip(),
        "colors": [str(x).strip() for x in (data.get("colors") or []) if str(x).strip()],
        "motifs": [str(x).strip() for x in (data.get("motifs") or []) if str(x).strip()],
        "description": str(data.get("description") or "").strip(),
        "tags": [str(x).strip() for x in (data.get("tags") or []) if str(x).strip()],
    }


def _image_bytes_to_jpeg_b64(raw_bytes: bytes, max_side: int = 640) -> tuple[str, bytes]:
    if len(raw_bytes) <= 90_000 and raw_bytes[:3] == b"\xff\xd8\xff":
        return base64.b64encode(raw_bytes).decode("ascii"), raw_bytes
    with Image.open(io.BytesIO(raw_bytes)) as img:
        img.load()
        rgb = img.convert("RGB")
        rgb.thumbnail((max_side, max_side), Image.BILINEAR)
        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=82)
        jpeg_bytes = buf.getvalue()
    return base64.b64encode(jpeg_bytes).decode("ascii"), jpeg_bytes


def extract_image_metadata(raw_bytes: bytes, provider: str | None = None) -> dict[str, Any]:
    """Extract structured craft/catalogue metadata from an image using Gemini or Grok Vision."""
    chosen = (provider or _env("METADATA_LLM", "gemini")).lower()
    gemini_key = _env("GEMINI_API_KEY")
    xai_key = _env("XAI_API_KEY")

    if chosen == "auto":
        chosen = "gemini" if gemini_key else ("grok" if xai_key else "gemini")

    digest = hashlib.sha256(raw_bytes).hexdigest()
    cache_key = f"{chosen}:{digest}"
    cached = _lru_get(_img_meta_cache, cache_key)
    if cached is not None:
        return dict(cached)

    b64, jpeg_bytes = _image_bytes_to_jpeg_b64(raw_bytes, max_side=384)

    if chosen == "gemini":
        if not gemini_key:
            raise ValueError("GEMINI_API_KEY is not set in backend/.env")
        configured_model = _env("GEMINI_VISION_MODEL", "gemini-3.5-flash-lite")
        candidates = [configured_model] + [
            m
            for m in (
                "gemini-3.5-flash-lite",
                "gemini-3.1-flash-lite",
                "gemini-3.5-flash",
                "gemini-2.5-flash-lite",
                "gemini-2.5-flash",
            )
            if m != configured_model
        ]
        from google.genai import types

        last_exc: Exception | None = None
        for model_name in candidates:
            try:
                resp = _gemini_generate_json(
                    model_name,
                    [
                        types.Part.from_bytes(data=jpeg_bytes, mime_type="image/jpeg"),
                        METADATA_PROMPT,
                    ],
                    temperature=0.2,
                    minimal_thinking=True,
                )
                parsed = _parse_json_object(resp.text or "")
                out = {"provider": "gemini", "model": model_name, **parsed}
                _lru_set(_img_meta_cache, cache_key, out, maxsize=128)
                return out
            except Exception as exc:
                last_exc = exc
                err_s = str(exc).upper()
                if not any(tok in err_s for tok in ("NOT_FOUND", "404", "503", "UNAVAILABLE", "429", "RESOURCE_EXHAUSTED", "TIMEOUT", "DEADLINE")):
                    raise
        raise last_exc or RuntimeError("No Gemini vision model succeeded")

    if chosen == "grok":
        if not xai_key:
            raise ValueError("XAI_API_KEY is not set in backend/.env")
        model_name = _env("GROK_VISION_MODEL", "grok-2-vision-1212")
        base_url = _env("XAI_BASE_URL", "https://api.x.ai/v1")
        from openai import OpenAI

        client = OpenAI(api_key=xai_key, base_url=base_url)
        resp = client.chat.completions.create(
            model=model_name,
            temperature=0.2,
            messages=[
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": METADATA_PROMPT},
                        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
                    ],
                }
            ],
        )
        raw_text = resp.choices[0].message.content or ""
        parsed = _parse_json_object(raw_text)
        return {"provider": "grok", "model": model_name, **parsed}

    raise ValueError(f"Unsupported metadata LLM provider: {chosen}. Use 'gemini' or 'grok'.")


def _load_openclip():
    global _openclip_bundle
    if _openclip_bundle is not None:
        return _openclip_bundle
    with _rag_lock:
        if _openclip_bundle is not None:
            return _openclip_bundle
        import open_clip
        import torch

        model_name = _env("OPENCLIP_MODEL", "ViT-B-32")
        pretrained = _env("OPENCLIP_PRETRAINED", "laion2b_s34b_b79k")
        model, _, preprocess = open_clip.create_model_and_transforms(model_name, pretrained=pretrained)
        tokenizer = open_clip.get_tokenizer(model_name)
        model.eval()
        _openclip_bundle = (model, preprocess, tokenizer, torch, f"openclip:{model_name}/{pretrained}")
        return _openclip_bundle


def _openclip_available() -> bool:
    return ai.is_remote_worker_enabled() or _openclip_bundle is not None or importlib.util.find_spec("open_clip") is not None


def _encode_images_openclip_batch(images: list[Image.Image]) -> list[list[float]]:
    if not images:
        return []
    if ai.is_remote_worker_enabled():
        try:
            img_vecs, _ = ai.remote_embed_openclip(images=images)
            if len(img_vecs) == len(images):
                return img_vecs
        except Exception:
            pass
    if not _openclip_available():
        return []
    try:
        model, preprocess, _, torch, _ = _load_openclip()
        batch = torch.stack([preprocess(im.convert("RGB")) for im in images])
        with torch.inference_mode():
            feats = model.encode_image(batch)
            feats = feats / feats.norm(dim=-1, keepdim=True).clamp(min=1e-12)
        return [[float(x) for x in row] for row in feats.cpu().tolist()]
    except Exception:
        return [[float(x) for x in ai.embed_image(im.convert("RGB"))["vector"]] for im in images]


def _encode_image_openclip_views(image: Image.Image, *, multi_view: bool = True) -> list[list[float]]:
    """Return [full_vec, focus/trim_vec, hflip_vec, rot180_vec] in one batched forward pass."""
    if not _openclip_available():
        return []
    from PIL import ImageOps

    rgb = image.convert("RGB")
    flipped = ImageOps.mirror(rgb)
    if multi_view and min(rgb.size) >= 96:
        trimmed = ai.trim_uniform_border(rgb)
        focus_im = trimmed if trimmed is not None else ai.center_crop_image(rgb, 0.72)
        vecs = _encode_images_openclip_batch([rgb, focus_im, flipped, rgb.rotate(180)])
        return vecs
    return _encode_images_openclip_batch([rgb, flipped])


def _encode_image_openclip(image: Image.Image, *, multi_view: bool = False) -> list[float]:
    if not _openclip_available():
        return []
    try:
        rgb = image.convert("RGB")
        if multi_view and min(rgb.size) >= 96:
            vecs = _encode_images_openclip_batch([rgb, ai.center_crop_image(rgb, 0.72)])
            if len(vecs) < 2:
                return []
            f_vec, c_vec = vecs
            arr = 0.72 * np.asarray(f_vec, dtype=np.float32) + 0.28 * np.asarray(c_vec, dtype=np.float32)
            norm = float(np.linalg.norm(arr)) or 1.0
            return (arr / norm).tolist()
        vecs = _encode_images_openclip_batch([rgb])
        return vecs[0] if vecs else []
    except Exception:
        res = ai.embed_image(image.convert("RGB"))
        return [float(x) for x in res["vector"]]


def _encode_text_openclip(text: str) -> list[float]:
    key = (text or "").strip()
    cached = _lru_get(_openclip_text_cache, key)
    if cached is not None:
        return cached
    if ai.is_remote_worker_enabled():
        try:
            _, txt_vecs = ai.remote_embed_openclip(texts=[key])
            if txt_vecs:
                vec = [float(x) for x in txt_vecs[0]]
                _lru_set(_openclip_text_cache, key, vec, maxsize=256)
                return vec
        except Exception:
            pass
    try:
        model, _, tokenizer, torch, _ = _load_openclip()
        tokens = tokenizer([key])
        with torch.inference_mode():
            feat = model.encode_text(tokens)
            feat = feat / feat.norm(dim=-1, keepdim=True).clamp(min=1e-12)
        vec = [float(x) for x in feat.cpu().numpy()[0].tolist()]
        _lru_set(_openclip_text_cache, key, vec, maxsize=256)
        return vec
    except Exception:
        return [0.0] * 512


def _open_fast_stored_image(rel_path: str, storage_root: Path) -> Image.Image:
    """Prefer pre-generated *_thumb.jpg when present on local disk for 5-10x faster embedding."""
    if rel_path and not rel_path.startswith("http"):
        p = storage_root / rel_path
        thumb_candidate = p.with_name(f"{p.stem}_thumb.jpg")
        if thumb_candidate.is_file():
            with Image.open(thumb_candidate) as im:
                im.load()
                return im.convert("RGB")
    with open_stored_image(rel_path, storage_root) as img:
        return img.convert("RGB")


def _decode_image_spec(item: str, storage_root: Path) -> tuple[Image.Image | None, bool]:
    """Decode imgfile://, imgb64://, or imgcrop://[x,y,w,h]|b64 into a PIL Image and multi_view flag."""
    if item.startswith(_IMG_FILE_PREFIX):
        rel = item[len(_IMG_FILE_PREFIX) :]
        return _open_fast_stored_image(rel, storage_root), False
    if item.startswith(_IMG_CROP_PREFIX):
        rest = item[len(_IMG_CROP_PREFIX) :]
        box_str, _, b64 = rest.partition("|")
        raw = base64.b64decode(b64)
        with Image.open(io.BytesIO(raw)) as img:
            img.load()
            crop_box = json.loads(box_str)
            return ai.crop_normalized(img.convert("RGB"), crop_box), False
    if item.startswith(_IMG_B64_PREFIX):
        raw = base64.b64decode(item[len(_IMG_B64_PREFIX) :])
        with Image.open(io.BytesIO(raw)) as img:
            img.load()
            return img.convert("RGB"), True
    return None, False


def _build_openclip_embeddings(storage_root: Path):
    _, Embeddings, _, _ = _import_langchain()

    class OpenCLIPEmbeddings(Embeddings):
        def embed_documents(self, texts: list[str]) -> list[list[float]]:
            vectors: list[list[float] | None] = [None] * len(texts)
            batch_indices: list[int] = []
            batch_imgs: list[Image.Image] = []
            for idx, item in enumerate(texts):
                img, multi_view = _decode_image_spec(item, storage_root)
                if img is not None:
                    if multi_view:
                        vectors[idx] = _encode_image_openclip(img, multi_view=True)
                    else:
                        batch_indices.append(idx)
                        batch_imgs.append(img)
                else:
                    vectors[idx] = _encode_text_openclip(item)
            for start in range(0, len(batch_imgs), 32):
                chunk_vecs = _encode_images_openclip_batch(batch_imgs[start : start + 32])
                for j, vec in enumerate(chunk_vecs):
                    vectors[batch_indices[start + j]] = vec
            return [v if v is not None else [0.0] * 512 for v in vectors]

        def embed_query(self, text: str) -> list[float]:
            if text.startswith((_IMG_FILE_PREFIX, _IMG_B64_PREFIX, _IMG_CROP_PREFIX)):
                return self.embed_documents([text])[0]
            return _encode_text_openclip(text)

    return OpenCLIPEmbeddings()


def _build_dinov2_embeddings(storage_root: Path):
    _, Embeddings, _, _ = _import_langchain()

    class DINOv2Embeddings(Embeddings):
        def embed_documents(self, texts: list[str]) -> list[list[float]]:
            vectors: list[list[float] | None] = [None] * len(texts)
            batch_indices: list[int] = []
            batch_imgs: list[Image.Image] = []
            for idx, item in enumerate(texts):
                img, multi_view = _decode_image_spec(item, storage_root)
                if img is not None:
                    if multi_view:
                        vectors[idx] = ai.embed_dinov2(img, multi_view=True)["vector"]
                    else:
                        batch_indices.append(idx)
                        batch_imgs.append(img)
                else:
                    vectors[idx] = [0.0] * 384
            for start in range(0, len(batch_imgs), 32):
                try:
                    chunk_vecs = ai.embed_dinov2_batch(batch_imgs[start : start + 32])
                except Exception:
                    chunk_vecs = [ai.embed_dinov2(im)["vector"] for im in batch_imgs[start : start + 32]]
                for j, vec in enumerate(chunk_vecs):
                    vectors[batch_indices[start + j]] = vec
            return [v if v is not None else [0.0] * 384 for v in vectors]

        def embed_query(self, text: str) -> list[float]:
            return self.embed_documents([text])[0]

    return DINOv2Embeddings()


class _DirectGeminiEmbeddings:
    def __init__(self, model_name: str):
        self.model_name = model_name

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        client = _get_genai_client()
        out: list[list[float]] = []
        for start in range(0, len(texts), 50):
            batch = [t or " " for t in texts[start : start + 50]]
            resp = client.models.embed_content(model=self.model_name, contents=batch)
            embs = getattr(resp, "embeddings", None) or []
            for e in embs:
                out.append([float(v) for v in (getattr(e, "values", None) or [])])
        return out

    def embed_query(self, text: str) -> list[float]:
        vecs = self.embed_documents([text])
        return vecs[0] if vecs else []


def _build_gemini_embeddings():
    global _gemini_emb_singleton
    if _gemini_emb_singleton is not None:
        return _gemini_emb_singleton
    gemini_key = _env("GEMINI_API_KEY")
    if not gemini_key:
        raise ValueError("GEMINI_API_KEY is required for gemini-embedding-001")
    with _rag_lock:
        if _gemini_emb_singleton is None:
            model_name = _env("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001")
            try:
                from langchain_google_genai import GoogleGenerativeAIEmbeddings

                _gemini_emb_singleton = GoogleGenerativeAIEmbeddings(model=model_name, google_api_key=gemini_key)
            except Exception:
                _gemini_emb_singleton = _DirectGeminiEmbeddings(model_name)
    return _gemini_emb_singleton


def _encode_text_gemini_cached(text: str) -> list[float]:
    key = (text or "").strip()
    cached = _lru_get(_gemini_text_cache, key)
    if cached is not None:
        return cached
    vec = _build_gemini_embeddings().embed_query(key)
    _lru_set(_gemini_text_cache, key, vec, maxsize=256)
    return vec


def _docstore_path() -> Path:
    p = _resolve_path(_env("DOCSTORE_PATH"), "storage/docstore.json")
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _load_parent_store():
    Document, _, _, InMemoryStore = _import_langchain()
    if _active_store_type() == "pgvector":
        from sqlalchemy import func
        from .db import RagParentDoc, SessionLocal

        now_mono = time.monotonic()
        with _cache_lock:
            if (
                _docstore_cache["store"] is not None
                and _docstore_cache["path"] == "pgvector"
                and _docstore_cache["mtime_ns"] != -1
                and (now_mono - float(_docstore_cache.get("checked_at") or 0.0)) < _CACHE_TTL_SECONDS
            ):
                return _docstore_cache["store"]

        store = InMemoryStore()
        db = SessionLocal()
        sig: tuple[int, int, int] = (0, 0, _pg_docstore_version)
        try:
            count_val, max_id = db.query(func.count(RagParentDoc.id), func.max(RagParentDoc.id)).one()
            sig = (int(count_val or 0), int(max_id or 0), _pg_docstore_version)
            with _cache_lock:
                if (
                    _docstore_cache["store"] is not None
                    and _docstore_cache["path"] == "pgvector"
                    and _docstore_cache["mtime_ns"] == sig
                ):
                    _docstore_cache["checked_at"] = now_mono
                    return _docstore_cache["store"]
            rows = db.query(RagParentDoc).all()
            pairs = []
            for row in rows:
                try:
                    meta = json.loads(row.metadata_json or "{}")
                except Exception:
                    meta = {}
                pairs.append((row.doc_id, Document(page_content=row.page_content or "", metadata=meta)))
            if pairs:
                store.mset(pairs)
        except Exception:
            pass
        finally:
            db.close()
        with _cache_lock:
            _docstore_cache.update({"path": "pgvector", "mtime_ns": sig, "store": store, "checked_at": now_mono})
        return store

    path = _docstore_path()
    mtime_ns = path.stat().st_mtime_ns if path.exists() else -1
    with _cache_lock:
        if _docstore_cache["store"] is not None and _docstore_cache["path"] == str(path) and _docstore_cache["mtime_ns"] == mtime_ns:
            return _docstore_cache["store"]

    store = InMemoryStore()
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            pairs = []
            for doc_id, payload in raw.items():
                pairs.append(
                    (
                        doc_id,
                        Document(
                            page_content=payload.get("page_content", ""),
                            metadata=payload.get("metadata", {}),
                        ),
                    )
                )
            if pairs:
                store.mset(pairs)
        except Exception:
            pass
    with _cache_lock:
        _docstore_cache.update({"path": str(path), "mtime_ns": mtime_ns, "store": store})
    return store


def _save_parent_store(store, doc_ids: Sequence[str] | None = None) -> None:
    global _pg_docstore_version
    if _active_store_type() == "pgvector":
        from .db import RagParentDoc, SessionLocal

        db = SessionLocal()
        try:
            keys = list(dict.fromkeys(doc_ids)) if doc_ids is not None else list(store.store.keys())
            existing = (
                {r.doc_id: r for r in db.query(RagParentDoc).filter(RagParentDoc.doc_id.in_(keys)).all()}
                if keys
                else {}
            )
            for doc_id in keys:
                doc = store.store.get(doc_id)
                if doc is None:
                    continue
                content = getattr(doc, "page_content", "") or ""
                meta_json = json.dumps(getattr(doc, "metadata", {}) or {}, ensure_ascii=False)
                row = existing.get(doc_id)
                if row is None:
                    db.add(RagParentDoc(doc_id=doc_id, page_content=content, metadata_json=meta_json))
                else:
                    row.page_content = content
                    row.metadata_json = meta_json
            db.commit()
        finally:
            db.close()
        with _cache_lock:
            _pg_docstore_version += 1
            # Force re-sync of (count, max_id, version) tuple while keeping store readable
            _docstore_cache.update({"path": "pgvector", "mtime_ns": -1, "store": store, "checked_at": 0.0})
            _sha256_cache["checked_at"] = 0.0
        return

    path = _docstore_path()
    serializable = {}
    for doc_id, doc in store.store.items():
        serializable[doc_id] = {
            "page_content": getattr(doc, "page_content", ""),
            "metadata": getattr(doc, "metadata", {}),
        }
    path.write_text(json.dumps(serializable, ensure_ascii=False, indent=2), encoding="utf-8")
    mtime_ns = path.stat().st_mtime_ns if path.exists() else -1
    with _cache_lock:
        _docstore_cache.update({"path": str(path), "mtime_ns": mtime_ns, "store": store})


def _delete_parent_doc_pgvector(model_no: str) -> None:
    global _pg_docstore_version
    from .db import RagParentDoc, SessionLocal

    db = SessionLocal()
    try:
        db.query(RagParentDoc).filter(RagParentDoc.doc_id == model_no).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()
    with _cache_lock:
        _pg_docstore_version += 1
        _docstore_cache["mtime_ns"] = -1
        _docstore_cache["checked_at"] = 0.0
        _sha256_cache["checked_at"] = 0.0


def _chroma_dir(kind: str) -> Path:
    root = _resolve_path(_env("CHROMA_DIR"), "storage/chroma")
    target = root / kind
    target.mkdir(parents=True, exist_ok=True)
    return target


def _faiss_dir(kind: str) -> Path:
    root = _resolve_path(_env("FAISS_DIR"), "storage/faiss")
    target = root / kind
    target.mkdir(parents=True, exist_ok=True)
    return target


def _open_vectorstore(store_type: str, kind: str, embedding_fn):
    if store_type == "pgvector":
        return None
    cache_key = (store_type, kind)
    with _cache_lock:
        cached = _vs_cache.get(cache_key)
    if cached is not None:
        return cached

    collection_name = f"yindu_{kind}"
    if store_type == "chroma":
        from langchain_chroma import Chroma

        vs = Chroma(
            collection_name=collection_name,
            embedding_function=embedding_fn,
            persist_directory=str(_chroma_dir(kind)),
            collection_metadata={"hnsw:space": "cosine"},
        )
        with _cache_lock:
            _vs_cache[cache_key] = vs
        return vs
    if store_type == "faiss":
        from langchain_community.vectorstores import FAISS

        fdir = _faiss_dir(kind)
        if (fdir / "index.faiss").exists():
            vs = FAISS.load_local(str(fdir), embedding_fn, allow_dangerous_deserialization=True)
            with _cache_lock:
                _vs_cache[cache_key] = vs
            return vs
        return None
    raise ValueError(f"Unsupported vector store '{store_type}'. Choose 'pgvector', 'chroma', or 'faiss'.")


def _invalidate_store_caches(store_type: str, kind: str) -> None:
    with _cache_lock:
        _hot_matrix_cache.pop(kind, None)
        _hot_matrix_cache.pop(f"{store_type}:{kind}", None)
        if store_type == "faiss":
            _vs_cache.pop((store_type, kind), None)


def _delete_model_from_pgvector(kind: str, model_no: str) -> None:
    from .db import RagVector, SessionLocal

    db = SessionLocal()
    try:
        db.query(RagVector).filter(RagVector.kind == kind, RagVector.doc_id == model_no).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()


def _pgvector_upsert(kind: str, docs: list[Any], embedding_fn) -> int:
    if not docs or embedding_fn is None:
        return 0
    from .db import RagVector, SessionLocal

    texts = [getattr(d, "page_content", "") or "" for d in docs]
    vectors: list[list[float]] = []
    for start in range(0, len(texts), 32):
        vectors.extend(embedding_fn.embed_documents(texts[start : start + 32]))

    db = SessionLocal()
    added = 0
    try:
        for doc, vec in zip(docs, vectors):
            if not vec or not any(float(x) != 0.0 for x in vec):
                continue
            meta = getattr(doc, "metadata", {}) or {}
            doc_id = str(meta.get("doc_id") or "").strip()
            if not doc_id:
                continue
            compact = [round(float(x), 6) for x in vec]
            db.add(
                RagVector(
                    kind=kind,
                    doc_id=doc_id,
                    photo_id=meta.get("photo_id"),
                    storage_path=str(meta.get("storage_path") or ""),
                    thumb_path=str(meta.get("thumb_path") or ""),
                    child_kind=str(meta.get("kind") or kind),
                    category=str(meta.get("category") or ""),
                    ai_category=str(meta.get("ai_category") or ""),
                    content=str(getattr(doc, "page_content", "") or ""),
                    embedding_json=json.dumps(compact),
                    dim=len(compact),
                )
            )
            added += 1
        db.commit()
    finally:
        db.close()
    return added


def _pgvector_counts() -> dict[str, int]:
    from sqlalchemy import func
    from .db import RagVector, SessionLocal

    db = SessionLocal()
    try:
        rows = db.query(RagVector.kind, func.count(RagVector.id)).group_by(RagVector.kind).all()
        return {str(k): int(c or 0) for k, c in rows}
    except Exception:
        return {}
    finally:
        db.close()


def _pgvector_parent_counts() -> tuple[int, int]:
    from sqlalchemy import func
    from .db import Model, RagParentDoc, SessionLocal

    db = SessionLocal()
    try:
        total_docs = int(db.query(func.count(RagParentDoc.id)).scalar() or 0)
        enriched = int(
            db.query(func.count(Model.id))
            .filter(Model.ai_metadata_json.isnot(None), Model.ai_metadata_json != "")
            .scalar()
            or 0
        )
        return total_docs, enriched
    except Exception:
        return 0, 0
    finally:
        db.close()


def _get_hot_matrix(kind: str, embedding_fn, *, store_type: str | None = None) -> dict[str, Any] | None:
    """Return cached L2-normalized float32 embedding matrix + metadatas for Chroma or pgvector."""
    resolved_store = _active_store_type(store_type)
    if resolved_store == "pgvector":
        from sqlalchemy import func
        from .db import RagVector, SessionLocal

        cache_key = f"pgvector:{kind}"
        now_mono = time.monotonic()
        with _cache_lock:
            cached = _hot_matrix_cache.get(cache_key)
            if cached is not None and (now_mono - float(cached.get("checked_at") or 0.0)) < _CACHE_TTL_SECONDS:
                return cached
        db = SessionLocal()
        try:
            count_val, max_id = db.query(func.count(RagVector.id), func.max(RagVector.id)).filter(RagVector.kind == kind).one()
            count = int(count_val or 0)
            sig = (count, int(max_id or 0))
            with _cache_lock:
                cached = _hot_matrix_cache.get(cache_key)
                if cached is not None and cached.get("sig") == sig:
                    cached["checked_at"] = now_mono
                    return cached
            if count == 0:
                entry = {"count": 0, "sig": sig, "matrix": None, "metadatas": [], "checked_at": now_mono}
                with _cache_lock:
                    _hot_matrix_cache[cache_key] = entry
                return entry
            rows = (
                db.query(
                    RagVector.doc_id,
                    RagVector.photo_id,
                    RagVector.storage_path,
                    RagVector.thumb_path,
                    RagVector.child_kind,
                    RagVector.category,
                    RagVector.ai_category,
                    RagVector.embedding_json,
                )
                .filter(RagVector.kind == kind)
                .order_by(RagVector.id.asc())
                .all()
            )
        finally:
            db.close()

        embs: list[list[float]] = []
        metas: list[dict[str, Any]] = []
        expected_dim: int | None = None
        for r in rows:
            try:
                vec = json.loads(r.embedding_json or "[]")
            except Exception:
                continue
            if not vec:
                continue
            if expected_dim is None:
                expected_dim = len(vec)
            if len(vec) != expected_dim:
                continue
            embs.append(vec)
            metas.append(
                {
                    "doc_id": r.doc_id,
                    "photo_id": r.photo_id,
                    "storage_path": r.storage_path or "",
                    "thumb_path": r.thumb_path or "",
                    "kind": r.child_kind or kind,
                    "category": r.category or "",
                    "ai_category": r.ai_category or "",
                }
            )
        if not embs:
            return {"count": 0, "sig": sig, "matrix": None, "metadatas": []}
        mat = np.asarray(embs, dtype=np.float32)
        norms = np.linalg.norm(mat, axis=1, keepdims=True)
        norms[norms == 0] = 1.0
        mat = mat / norms
        entry = {"count": len(embs), "sig": sig, "matrix": mat, "metadatas": metas, "checked_at": now_mono}
        with _cache_lock:
            _hot_matrix_cache[cache_key] = entry
        return entry

    vs = _open_vectorstore("chroma", kind, embedding_fn)
    if vs is None:
        return None
    col = vs._collection
    count = col.count()
    with _cache_lock:
        cached = _hot_matrix_cache.get(kind)
        if cached is not None and cached["count"] == count:
            return cached
    if count == 0:
        entry = {"count": 0, "matrix": None, "metadatas": []}
        with _cache_lock:
            _hot_matrix_cache[kind] = entry
        return entry
    got = col.get(include=["embeddings", "metadatas"])
    embs = got.get("embeddings")
    metas = got.get("metadatas") or []
    if embs is None or len(embs) == 0:
        return {"count": 0, "matrix": None, "metadatas": []}
    mat = np.asarray(embs, dtype=np.float32)
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    mat = mat / norms
    entry = {"count": count, "matrix": mat, "metadatas": metas}
    with _cache_lock:
        _hot_matrix_cache[kind] = entry
    return entry


def _search_hot_matrix(
    kind: str,
    embedding_fn,
    query_vec: list[float] | list[list[float]],
    *,
    eligible_ids: set[str],
    has_facet_filter: bool,
    k: int,
    store_type: str | None = None,
    exclude_photo_ids: set[int] | None = None,
    exclude_doc_ids: set[str] | None = None,
) -> tuple[dict[str, float], dict[str, dict[str, Any]]]:
    """Sub-millisecond exact cosine search over cached Chroma or pgvector vectors (supports multi-view query vectors)."""
    entry = _get_hot_matrix(kind, embedding_fn, store_type=store_type)
    if not entry or entry["matrix"] is None or not query_vec:
        return {}, {}
    mat = entry["matrix"]
    vecs = query_vec if isinstance(query_vec[0], (list, tuple)) else [query_vec]
    view_weights = [1.0, 0.985, 0.97, 0.96] if len(vecs) >= 3 else [1.0, 0.97]
    q_rows = []
    for idx_v, v in enumerate(vecs):
        arr = np.asarray(v, dtype=np.float32)
        if arr.shape[0] != mat.shape[1]:
            continue
        qn = float(np.linalg.norm(arr))
        if qn == 0.0:
            continue
        arr = arr / qn
        vw = view_weights[idx_v] if idx_v < len(view_weights) else 0.96
        arr = arr * vw
        q_rows.append(arr)
    if not q_rows:
        return {}, {}
    q_mat = np.stack(q_rows, axis=0)  # (V, D)
    sims = np.max(mat @ q_mat.T, axis=1)

    best: dict[str, float] = {}
    best_photo: dict[str, dict[str, Any]] = {}
    metas = entry["metadatas"]
    ex_pids = exclude_photo_ids or set()
    ex_dids = exclude_doc_ids or set()
    # Aggregate across ALL indexed vectors so no candidate gets zeroed out before multi-signal fusion.
    for i, raw_sim in enumerate(sims.tolist()):
        meta = metas[i] or {}
        doc_id = meta.get("doc_id")
        if not doc_id or doc_id in ex_dids:
            continue
        pid = meta.get("photo_id")
        if pid is not None:
            try:
                if int(pid) in ex_pids:
                    continue
            except Exception:
                pass
        if has_facet_filter and (not eligible_ids or doc_id not in eligible_ids):
            continue
        sim = max(0.0, min(1.0, float(raw_sim)))
        if doc_id not in best or sim > best[doc_id]:
            best[doc_id] = sim
            if meta.get("storage_path"):
                best_photo[doc_id] = {
                    "photo_id": meta.get("photo_id"),
                    "storage_path": meta.get("storage_path", ""),
                    "thumb_path": meta.get("thumb_path", ""),
                }
    return best, best_photo


def _save_faiss_if_needed(store_type: str, kind: str, vectorstore) -> None:
    if store_type == "faiss" and vectorstore is not None:
        vectorstore.save_local(str(_faiss_dir(kind)))
        with _cache_lock:
            _vs_cache[(store_type, kind)] = vectorstore


def _model_parent_doc(model, photos, ai_meta: dict[str, Any] | None = None):
    Document, _, _, _ = _import_langchain()
    meta = ai_meta or {}
    content_parts = [
        f"Model: {model.model_no} — {model.name}",
        f"Category: {model.category or meta.get('category', '')}",
        f"Maker: {model.maker or ''}",
        f"Material: {model.material or meta.get('material', '')}",
        f"Description: {model.description or meta.get('description', '')}",
    ]
    if meta.get("subject"):
        content_parts.append(f"Subject: {meta['subject']}")
    if meta.get("shape_layout"):
        content_parts.append(f"Shape layout: {meta['shape_layout']}")
    if meta.get("work_type"):
        content_parts.append(f"Work type: {meta['work_type']}")
    if meta.get("colors"):
        content_parts.append(f"Colors: {', '.join(meta['colors'])}")
    if meta.get("motifs"):
        content_parts.append(f"Motifs: {', '.join(meta['motifs'])}")
    if meta.get("tags"):
        content_parts.append(f"Tags: {', '.join(meta['tags'])}")

    return Document(
        page_content="\n".join(p for p in content_parts if p.strip()),
        metadata={
            "doc_id": model.model_no,
            "model_no": model.model_no,
            "name": model.name,
            "category": model.category or "",
            "maker": model.maker or "",
            "material": model.material or "",
            "cost": float(model.cost or 0),
            "photo_count": len(photos or []),
            "ai_metadata": meta,
        },
    )


def _metadata_child_docs(model, ai_meta: dict[str, Any] | None = None):
    Document, _, _, _ = _import_langchain()
    meta = ai_meta or {}
    children = []
    catalogue_text = (
        f"Model {model.model_no}: {model.name}. Category: {model.category}. "
        f"Material: {model.material}. Maker: {model.maker}. {model.description}"
    ).strip()
    children.append(
        Document(
            page_content=catalogue_text,
            metadata={"doc_id": model.model_no, "kind": "catalogue_card", "category": model.category or ""},
        )
    )
    if meta:
        visual_text = (
            f"Primary subject: {meta.get('subject', '')}. Shape: {meta.get('shape_layout', '')}. "
            f"{meta.get('name', model.name)} ({meta.get('category', model.category)}). "
            f"Craft: {meta.get('work_type', '')}. Material: {meta.get('material', model.material)}. "
            f"Colors: {', '.join(meta.get('colors') or [])}. Motifs: {', '.join(meta.get('motifs') or [])}. "
            f"Tags: {', '.join(meta.get('tags') or [])}. {meta.get('description', '')}"
        ).strip()
        children.append(
            Document(
                page_content=visual_text,
                metadata={"doc_id": model.model_no, "kind": "llm_summary", "category": meta.get("category") or model.category or ""},
            )
        )
    return children


def _delete_model_from_chroma(kind: str, model_no: str, embedding_fn) -> None:
    try:
        vs = _open_vectorstore("chroma", kind, embedding_fn)
        if vs is not None:
            vs._collection.delete(where={"doc_id": model_no})
    except Exception:
        pass


def delete_model_vectors(model_no: str, storage_root: Path) -> None:
    """Remove parent and child vectors for a deleted model."""
    store_type = _active_store_type()
    store = _load_parent_store()
    store.mdelete([model_no])
    if store_type == "pgvector":
        _delete_parent_doc_pgvector(model_no)
        for kind in ("visual", "dinov2", "metadata"):
            _delete_model_from_pgvector(kind, model_no)
            _invalidate_store_caches("pgvector", kind)
        return

    _save_parent_store(store)
    _delete_model_from_chroma("visual", model_no, _build_openclip_embeddings(storage_root))
    _delete_model_from_chroma("dinov2", model_no, _build_dinov2_embeddings(storage_root))
    _invalidate_store_caches("chroma", "visual")
    _invalidate_store_caches("chroma", "dinov2")
    if _env("GEMINI_API_KEY"):
        try:
            _delete_model_from_chroma("metadata", model_no, _build_gemini_embeddings())
            _invalidate_store_caches("chroma", "metadata")
        except Exception:
            pass


def _parse_cost_filters(query_text: str) -> tuple[float | None, float | None]:
    """Extract min_cost / max_cost hints from natural-language queries."""
    q = (query_text or "").lower().replace(",", "")
    min_cost: float | None = None
    max_cost: float | None = None
    m_between = re.search(r"between\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(?:and|to|-)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)", q)
    if m_between:
        a, b = float(m_between.group(1)), float(m_between.group(2))
        return min(a, b), max(a, b)
    m_max = re.search(r"(?:under|below|less\s+than|max|upto|up\s+to|<=)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)", q)
    if m_max:
        max_cost = float(m_max.group(1))
    m_min = re.search(r"(?:above|over|more\s+than|min|at\s+least|>=)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)", q)
    if m_min:
        min_cost = float(m_min.group(1))
    return min_cost, max_cost


def _expand_craft_tokens(query_text: str) -> list[str]:
    tokens = [t for t in re.findall(r"[a-z0-9]+", (query_text or "").lower()) if len(t) >= 2]
    expanded = list(tokens)
    for tok in tokens:
        for syn in CRAFT_SYNONYMS.get(tok, []):
            expanded.extend(re.findall(r"[a-z0-9]+", syn.lower()))
    # Deduplicate preserving order
    seen: set[str] = set()
    out: list[str] = []
    for t in expanded:
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out


def _needs_llm_query_rewrite(raw: str) -> bool:
    words = raw.lower().split()
    if len(words) >= 5:
        return True
    phrases = ("looking for", "similar to", "something", "instead of", "without", "style of", "matching", "like ")
    low = raw.lower()
    return any(p in low for p in phrases)


def analyze_search_query(query_text: str, *, use_llm: bool = True) -> dict[str, Any]:
    """Parse natural-language search into visual prompt, semantic query, and structured filters."""
    raw = (query_text or "").strip()
    cache_key = (raw, bool(use_llm))
    cached = _lru_get(_query_analysis_cache, cache_key)
    if cached is not None:
        return dict(cached)

    min_cost, max_cost = _parse_cost_filters(raw)
    expanded_tokens = _expand_craft_tokens(raw)
    result: dict[str, Any] = {
        "raw_query": raw,
        "visual_query": raw,
        "semantic_query": " ".join(expanded_tokens) if expanded_tokens else raw,
        "expanded_terms": expanded_tokens,
        "filters": {
            "category": "",
            "colors": [],
            "motifs": [],
            "work_type": "",
            "min_cost": min_cost,
            "max_cost": max_cost,
        },
        "llm_used": False,
    }
    if not raw:
        return result

    gemini_key = _env("GEMINI_API_KEY")
    if not (use_llm and gemini_key and _needs_llm_query_rewrite(raw)):
        _lru_set(_query_analysis_cache, cache_key, result, maxsize=256)
        return result

    try:
        from google.genai import types

        configured_model = _env("GEMINI_VISION_MODEL", "gemini-3.5-flash-lite")
        prompt = f"""Analyze this Indian textile/embroidery catalogue search query: "{raw}"
Return ONLY valid JSON with:
{{
  "visual_query": "concise 6-14 word visual appearance prompt for CLIP image matching",
  "semantic_query": "expanded craft keywords, fabric, motifs, colors, and technique",
  "category": "one of {', '.join(CATEGORIES)} or empty string if unspecified",
  "colors": ["explicit color terms in query"],
  "motifs": ["explicit motif terms like floral, peacock, paisley, geometric"],
  "work_type": "explicit craft technique if mentioned else empty string",
  "min_cost": null or number,
  "max_cost": null or number
}}"""
        resp = _gemini_generate_json(configured_model, [prompt], temperature=0.1, minimal_thinking=True)
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", (resp.text or "").strip())
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            result["visual_query"] = str(parsed.get("visual_query") or raw).strip()
            sem = str(parsed.get("semantic_query") or "").strip()
            if sem:
                result["semantic_query"] = f"{sem} {' '.join(expanded_tokens)}".strip()
            result["filters"] = {
                "category": str(parsed.get("category") or "").strip(),
                "colors": [str(x).strip().lower() for x in (parsed.get("colors") or []) if str(x).strip()],
                "motifs": [str(x).strip().lower() for x in (parsed.get("motifs") or []) if str(x).strip()],
                "work_type": str(parsed.get("work_type") or "").strip().lower(),
                "min_cost": parsed.get("min_cost") if parsed.get("min_cost") is not None else min_cost,
                "max_cost": parsed.get("max_cost") if parsed.get("max_cost") is not None else max_cost,
            }
            result["llm_used"] = True
    except Exception:
        pass
    _lru_set(_query_analysis_cache, cache_key, result, maxsize=256)
    return result


def _score_lexical_and_filters(
    parent_store,
    query_terms: list[str],
    *,
    category: str = "",
    maker: str = "",
    min_cost: float | None = None,
    max_cost: float | None = None,
    raw_query: str = "",
) -> tuple[dict[str, float], set[str], dict[str, list[str]]]:
    """Compute lexical/attribute match scores and eligible model_no set from parent docstore."""
    scores: dict[str, float] = {}
    eligible: set[str] = set()
    matched_attrs: dict[str, list[str]] = {}
    q_low = (raw_query or "").strip().lower()
    cat_low = (category or "").strip().lower()
    maker_low = (maker or "").strip().lower()

    for doc_id, doc in parent_store.store.items():
        meta = getattr(doc, "metadata", {}) or {}
        ai_meta = meta.get("ai_metadata") or {}
        model_cat = str(meta.get("category") or "").lower()
        ai_cat = str(ai_meta.get("category") or "").lower()
        doc_maker = str(meta.get("maker") or "").lower()
        cost = float(meta.get("cost") or 0.0)

        if cat_low and cat_low != "all models":
            if cat_low not in model_cat and cat_low not in ai_cat:
                continue
        if maker_low and maker_low != "all":
            if maker_low not in doc_maker:
                continue
        if min_cost is not None and cost < float(min_cost):
            continue
        if max_cost is not None and max_cost > 0 and cost > float(max_cost):
            continue

        eligible.add(doc_id)
        if not query_terms and not q_low:
            continue

        hay_parts = [
            str(meta.get("model_no") or ""),
            str(meta.get("name") or ""),
            str(ai_meta.get("name") or ""),
            str(ai_meta.get("subject") or ""),
            str(ai_meta.get("shape_layout") or ""),
            model_cat,
            ai_cat,
            doc_maker,
            str(meta.get("material") or ""),
            str(ai_meta.get("material") or ""),
            str(ai_meta.get("work_type") or ""),
            " ".join(ai_meta.get("colors") or []),
            " ".join(ai_meta.get("motifs") or []),
            " ".join(ai_meta.get("tags") or []),
            str(getattr(doc, "page_content", "") or ""),
        ]
        hay = " ".join(hay_parts).lower()

        hits: list[str] = []
        if q_low and (q_low == str(meta.get("model_no") or "").lower() or q_low in str(meta.get("model_no") or "").lower()):
            hits.append(f"model:{meta.get('model_no')}")
            scores[doc_id] = 1.0
            matched_attrs[doc_id] = hits
            continue

        if query_terms:
            matched_count = 0
            weighted_hits = 0.0
            subject_hay = f"{ai_meta.get('subject') or ''} {ai_meta.get('shape_layout') or ''}".lower()
            struct_hay = " ".join(
                [
                    str(ai_meta.get("work_type") or ""),
                    " ".join(ai_meta.get("colors") or []),
                    " ".join(ai_meta.get("motifs") or []),
                    " ".join(ai_meta.get("tags") or []),
                    ai_cat,
                ]
            ).lower()
            for term in query_terms:
                if term in subject_hay:
                    matched_count += 1
                    weighted_hits += 2.0
                    if len(hits) < 4:
                        hits.append(term)
                elif term in struct_hay:
                    matched_count += 1
                    weighted_hits += 1.35
                    if len(hits) < 4:
                        hits.append(term)
                elif term in hay:
                    matched_count += 1
                    weighted_hits += 1.0
                    if len(hits) < 4:
                        hits.append(term)
            if matched_count > 0:
                score = min(1.0, weighted_hits / max(len(query_terms), 1))
                scores[doc_id] = round(score, 4)
                matched_attrs[doc_id] = hits

    return scores, eligible, matched_attrs


def _fast_candidate_thumb_bytes(m_no: str, item: dict[str, Any], storage_root: Path) -> bytes | None:
    """Return pre-generated JPEG thumbnail bytes directly from disk when available (zero PIL resize)."""
    thumb_rel = item.get("matched_thumb_path") or ""
    if thumb_rel and not thumb_rel.startswith("http"):
        tp = storage_root / thumb_rel
        if tp.is_file():
            return tp.read_bytes()
    rel_path = item.get("matched_photo_path") or ""
    if rel_path and not rel_path.startswith("http"):
        p = storage_root / rel_path
        thumb_sib = p.with_name(f"{p.stem}_thumb.jpg")
        if thumb_sib.is_file():
            return thumb_sib.read_bytes()
    model_dir = storage_root / "photos" / m_no
    if model_dir.is_dir():
        thumbs = sorted(model_dir.glob("*_thumb.jpg"))
        if thumbs:
            return thumbs[0].read_bytes()
        imgs = sorted(
            [f for f in model_dir.iterdir() if f.is_file() and f.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}]
        )
        if imgs:
            rel_path = f"photos/{m_no}/{imgs[0].name}"
    remote_source = (
        thumb_rel if thumb_rel.startswith(("http://", "https://"))
        else rel_path
    )
    if remote_source:
        if remote_source.startswith(("http://", "https://")) and "res.cloudinary.com/" in remote_source and "/upload/" in remote_source:
            try:
                import urllib.request

                fast_url = re.sub(
                    r"/upload/(?:[^/]+/)?(?=v\d+/|[^/]+/)",
                    "/upload/w_192,c_limit,f_jpg,q_75/",
                    remote_source,
                    count=1,
                )
                req = urllib.request.Request(fast_url, headers={"User-Agent": "YinduArtsERP/1.0"})
                with urllib.request.urlopen(req, timeout=8) as resp:
                    raw_jpg = resp.read()
                if raw_jpg:
                    return raw_jpg
            except Exception:
                pass
        try:
            with open_stored_image(remote_source, storage_root) as c_img:
                c_rgb = c_img.convert("RGB")
                c_rgb.thumbnail((192, 192), Image.BILINEAR)
                cbuf = io.BytesIO()
                c_rgb.save(cbuf, format="JPEG", quality=75)
                return cbuf.getvalue()
        except Exception:
            return None
    return None


def _rerank_hits_with_llm(
    storage_root: Path,
    candidates: list[dict[str, Any]],
    *,
    query_image: Image.Image | None = None,
    query_text: str = "",
    query_metadata: dict[str, Any] | None = None,
    top_n: int = 12,
) -> tuple[dict[str, dict[str, Any]], str | None]:
    """Batch Vision LLM re-ranker & match explainer over candidate thumbnails."""
    gemini_key = _env("GEMINI_API_KEY")
    if not gemini_key or not candidates:
        return {}, None

    from google.genai import types

    subset = candidates[:top_n]
    q_hash = ""
    if query_image is not None:
        q_small = query_image.convert("RGB")
        q_small.thumbnail((128, 128), Image.BILINEAR)
        q_hash = hashlib.sha256(q_small.tobytes()).hexdigest()[:16]
    rr_cache_key = f"{q_hash}:{query_text.strip()}:{','.join(c['model_no'] for c in subset)}"
    cached_rr = _lru_get(_rerank_cache, rr_cache_key)
    if cached_rr is not None:
        return dict(cached_rr), None

    parts: list[Any] = []
    q_desc = query_text.strip()
    if query_metadata:
        q_desc = (
            f"{q_desc} | Extracted query craft: {query_metadata.get('work_type', '')}, "
            f"colors={query_metadata.get('colors', [])}, motifs={query_metadata.get('motifs', [])}, "
            f"desc={query_metadata.get('description', '')}"
        ).strip(" |")

    header = (
        "You are an expert Indian textile & embroidery buyer for Yindu Arts Ygr.\n"
        "Compare the QUERY against EVERY CANDIDATE image below (and any metadata if present).\n"
        "Always inspect the candidate photograph directly even when metadata fields are sparse.\n"
        "Prioritize matching the primary subject/motif (e.g. bird vs dragonfly vs plain flower), silhouette/layout, "
        "craft technique, and color palette — do NOT score a candidate high solely because it shares a plain fabric "
        "background or generic floral fill when the main motif differs.\n"
        "Scoring rubric (0-100): 90-100 = exact design or direct variant; 75-89 = strong close match (same primary "
        "motif/subject & craft family, even if flower/accent color differs); 55-74 = partial style/floral match; "
        "<55 = weak/different motif.\n"
        "Score EVERY candidate 0-100 and write a crisp 6-14 word visual reason explaining why it matches or differs.\n"
        f"Text query context: {q_desc or '(visual photo query only)'}\n\n"
    )
    parts.append(header)

    if query_image is not None:
        q_copy = query_image.convert("RGB")
        q_copy.thumbnail((288, 288), Image.BILINEAR)
        buf = io.BytesIO()
        q_copy.save(buf, format="JPEG", quality=75)
        parts.append("QUERY IMAGE:")
        parts.append(types.Part.from_bytes(data=buf.getvalue(), mime_type="image/jpeg"))

    parts.append("CANDIDATES:")
    included_nos: list[str] = []
    with ThreadPoolExecutor(max_workers=min(8, max(1, len(subset)))) as thumb_pool:
        thumb_list = list(
            thumb_pool.map(lambda it: _fast_candidate_thumb_bytes(it["model_no"], it, storage_root), subset)
        )
    for idx, (item, thumb_bytes) in enumerate(zip(subset, thumb_list), start=1):
        m_no = item["model_no"]
        pdoc = item.get("parent_doc") or {}
        ai_meta = pdoc.get("ai_metadata") or {}
        parts.append(
            f"\nCandidate #{idx} | model_no={m_no} | name={pdoc.get('name', '')} | "
            f"category={ai_meta.get('category') or pdoc.get('category', '')} | "
            f"work={ai_meta.get('work_type', '')} | colors={ai_meta.get('colors', [])} | motifs={ai_meta.get('motifs', [])}"
        )
        if thumb_bytes:
            parts.append(types.Part.from_bytes(data=thumb_bytes, mime_type="image/jpeg"))
        included_nos.append(m_no)

    parts.append(
        "\nReturn ONLY valid JSON with an entry for EVERY single model_no listed above: "
        '{"rankings": [{"model_no": "...", "relevance": 0, "reason": "..."}]} '
        f"model_nos={included_nos}"
    )

    configured_model = _env("GEMINI_VISION_MODEL", "gemini-3.5-flash-lite")
    model_candidates = [configured_model] + [
        m for m in ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash") if m != configured_model
    ]
    last_exc: Exception | None = None
    try:
        resp = None
        for model_name in model_candidates:
            try:
                resp = _gemini_generate_json(model_name, parts, temperature=0.1, minimal_thinking=True)
                break
            except Exception as exc:
                last_exc = exc
                err_s = str(exc).upper()
                if not any(tok in err_s for tok in ("NOT_FOUND", "404", "503", "UNAVAILABLE", "429", "RESOURCE_EXHAUSTED", "TIMEOUT", "DEADLINE")):
                    raise
        if resp is None:
            raise last_exc or RuntimeError("No Gemini vision model succeeded")
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", (resp.text or "").strip())
        parsed = json.loads(text)
        rankings = parsed.get("rankings") if isinstance(parsed, dict) else []
        by_no: dict[str, dict[str, Any]] = {}
        for row in rankings or []:
            m_no = str(row.get("model_no") or "").strip()
            if not m_no:
                continue
            rel = max(0.0, min(100.0, float(row.get("relevance") or 0.0)))
            by_no[m_no] = {
                "llm_score": rel / 100.0,
                "reason": str(row.get("reason") or "").strip(),
            }
        if by_no:
            _lru_set(_rerank_cache, rr_cache_key, by_no, maxsize=64)
        return by_no, None
    except Exception as exc:
        return {}, f"AI re-ranker skipped: {exc}"


def upsert_parent_docs(models_with_photos: list[tuple[Any, list[Any]]]) -> None:
    """Immediately add/update parent docstore entries so newly created/edited models are searchable via text & filters at once."""
    if not models_with_photos:
        return
    parent_store = _load_parent_store()
    pairs = []
    for model, photos in models_with_photos:
        ai_meta: dict[str, Any] = {}
        if getattr(model, "ai_metadata_json", ""):
            try:
                ai_meta = json.loads(model.ai_metadata_json or "{}")
            except Exception:
                ai_meta = {}
        pairs.append((model.model_no, _model_parent_doc(model, photos, ai_meta)))
    if pairs:
        parent_store.mset(pairs)
        _save_parent_store(parent_store, doc_ids=[doc_id for doc_id, _ in pairs])


def index_models_rag(
    models_with_photos: list[tuple[Any, list[Any]]],
    storage_root: Path,
    *,
    vector_store: str | None = None,
    extract_metadata: bool = False,
    llm_provider: str | None = None,
    db_session=None,
    skip_existing: bool = False,
    index_dinov2: bool = True,
    reset_faiss: bool | None = None,
) -> dict[str, Any]:
    """Index models into MultiVectorRetriever (pgvector, ChromaDB, or FAISS with OpenCLIP + DINOv2 + Gemini metadata)."""
    Document, _, MultiVectorRetriever, _ = _import_langchain()
    store_type = _active_store_type(vector_store)
    parent_store = _load_parent_store()

    if skip_existing and len(models_with_photos) == 1:
        m0 = models_with_photos[0][0]
        if m0.model_no in parent_store.store:
            return {
                "vector_store": store_type,
                "models_indexed": 0,
                "visual_vectors_added": 0,
                "dinov2_vectors_added": 0,
                "metadata_vectors_added": 0,
                "metadata_extracted": 0,
                "gemini_embedding_enabled": bool(_env("GEMINI_API_KEY")),
                "errors": [],
                "skipped": True,
            }

    openclip_ready = _openclip_available()
    visual_emb = _build_openclip_embeddings(storage_root) if openclip_ready else None
    visual_vs = _open_vectorstore(store_type, "visual", visual_emb) if openclip_ready else None

    dinov2_ready = bool(index_dinov2 and ai.server_vision_available())
    dinov2_emb = _build_dinov2_embeddings(storage_root) if dinov2_ready else None
    dinov2_vs = _open_vectorstore(store_type, "dinov2", dinov2_emb) if dinov2_ready else None

    has_gemini_key = bool(_env("GEMINI_API_KEY"))
    meta_vs = None
    meta_emb = None
    if has_gemini_key:
        meta_emb = _build_gemini_embeddings()
        meta_vs = _open_vectorstore(store_type, "metadata", meta_emb)

    FAISS = None
    if store_type == "faiss":
        from langchain_community.vectorstores import FAISS as _FAISS

        FAISS = _FAISS

    visual_docs_to_add = []
    dinov2_docs_to_add = []
    meta_docs_to_add = []
    parent_pairs = []
    extracted_count = 0
    errors: list[dict[str, str]] = []

    for model, photos in models_with_photos:
        ai_meta: dict[str, Any] = {}
        if getattr(model, "ai_metadata_json", ""):
            try:
                ai_meta = json.loads(model.ai_metadata_json or "{}")
            except Exception:
                ai_meta = {}

        if extract_metadata and not ai_meta and photos:
            try:
                with open_stored_image(photos[0].storage_path, storage_root) as img:
                    buf = io.BytesIO()
                    img.convert("RGB").save(buf, format="JPEG", quality=90)
                    ai_meta = extract_image_metadata(buf.getvalue(), provider=llm_provider)
                if db_session is not None and hasattr(model, "ai_metadata_json"):
                    model.ai_metadata_json = json.dumps(ai_meta, ensure_ascii=False)
                extracted_count += 1
            except Exception as exc:
                errors.append({"model_no": model.model_no, "stage": "llm_metadata", "error": str(exc)})

        parent_doc = _model_parent_doc(model, photos, ai_meta)
        parent_pairs.append((model.model_no, parent_doc))

        if store_type == "pgvector":
            if openclip_ready:
                _delete_model_from_pgvector("visual", model.model_no)
            if dinov2_emb is not None:
                _delete_model_from_pgvector("dinov2", model.model_no)
            if meta_emb is not None:
                _delete_model_from_pgvector("metadata", model.model_no)
        elif store_type == "chroma":
            if openclip_ready:
                _delete_model_from_chroma("visual", model.model_no, visual_emb)
            if dinov2_emb is not None:
                _delete_model_from_chroma("dinov2", model.model_no, dinov2_emb)
            if meta_emb is not None:
                _delete_model_from_chroma("metadata", model.model_no, meta_emb)

        ai_cat = str(ai_meta.get("category") or "")
        for photo in photos:
            pmeta = {
                "doc_id": model.model_no,
                "photo_id": photo.id,
                "storage_path": photo.storage_path,
                "thumb_path": getattr(photo, "thumb_path", "") or "",
                "kind": "visual",
                "category": model.category or "",
                "ai_category": ai_cat,
            }
            if openclip_ready:
                visual_docs_to_add.append(Document(page_content=f"{_IMG_FILE_PREFIX}{photo.storage_path}", metadata=pmeta))
            if dinov2_ready:
                dinov2_docs_to_add.append(Document(page_content=f"{_IMG_FILE_PREFIX}{photo.storage_path}", metadata={**pmeta, "kind": "dinov2"}))

        for child in _metadata_child_docs(model, ai_meta):
            meta_docs_to_add.append(child)

    if parent_pairs:
        parent_store.mset(parent_pairs)
        _save_parent_store(parent_store, doc_ids=[doc_id for doc_id, _ in parent_pairs])

    if db_session is not None:
        db_session.commit()

    should_reset_faiss = (len(models_with_photos) > 1) if reset_faiss is None else reset_faiss

    visual_added = 0
    if visual_docs_to_add:
        if store_type == "pgvector":
            visual_added = _pgvector_upsert("visual", visual_docs_to_add, visual_emb)
        elif store_type == "faiss":
            if visual_vs is None or should_reset_faiss:
                visual_vs = FAISS.from_documents(visual_docs_to_add, visual_emb)
            else:
                visual_vs.add_documents(visual_docs_to_add)
            _save_faiss_if_needed("faiss", "visual", visual_vs)
            visual_added = len(visual_docs_to_add)
        else:
            retriever_vis = MultiVectorRetriever(vectorstore=visual_vs, docstore=parent_store, id_key="doc_id")
            retriever_vis.vectorstore.add_documents(visual_docs_to_add)
            visual_added = len(visual_docs_to_add)

    dinov2_added = 0
    if dinov2_docs_to_add and dinov2_emb is not None:
        try:
            if store_type == "pgvector":
                dinov2_added = _pgvector_upsert("dinov2", dinov2_docs_to_add, dinov2_emb)
            elif store_type == "faiss":
                if dinov2_vs is None or should_reset_faiss:
                    dinov2_vs = FAISS.from_documents(dinov2_docs_to_add, dinov2_emb)
                else:
                    dinov2_vs.add_documents(dinov2_docs_to_add)
                _save_faiss_if_needed("faiss", "dinov2", dinov2_vs)
                dinov2_added = len(dinov2_docs_to_add)
            else:
                retriever_dino = MultiVectorRetriever(vectorstore=dinov2_vs, docstore=parent_store, id_key="doc_id")
                retriever_dino.vectorstore.add_documents(dinov2_docs_to_add)
                dinov2_added = len(dinov2_docs_to_add)
        except Exception as exc:
            errors.append({"model_no": "*", "stage": "dinov2_embedding", "error": str(exc)})

    meta_added = 0
    if meta_docs_to_add and meta_emb is not None:
        try:
            if store_type == "pgvector":
                meta_added = _pgvector_upsert("metadata", meta_docs_to_add, meta_emb)
            else:
                batch_size = 50
                for start in range(0, len(meta_docs_to_add), batch_size):
                    batch = meta_docs_to_add[start : start + batch_size]
                    if store_type == "faiss":
                        if meta_vs is None or (should_reset_faiss and start == 0):
                            meta_vs = FAISS.from_documents(batch, meta_emb)
                        else:
                            meta_vs.add_documents(batch)
                    else:
                        retriever_meta = MultiVectorRetriever(vectorstore=meta_vs, docstore=parent_store, id_key="doc_id")
                        retriever_meta.vectorstore.add_documents(batch)
                    meta_added += len(batch)
                if store_type == "faiss" and meta_vs is not None:
                    _save_faiss_if_needed("faiss", "metadata", meta_vs)
        except Exception as exc:
            errors.append({"model_no": "*", "stage": "gemini_metadata_embedding", "error": str(exc)})

    _invalidate_store_caches(store_type, "visual")
    _invalidate_store_caches(store_type, "dinov2")
    _invalidate_store_caches(store_type, "metadata")

    return {
        "vector_store": store_type,
        "models_indexed": len(parent_pairs),
        "visual_vectors_added": visual_added,
        "dinov2_vectors_added": dinov2_added,
        "metadata_vectors_added": meta_added,
        "metadata_extracted": extracted_count,
        "gemini_embedding_enabled": has_gemini_key,
        "errors": errors,
    }


def upsert_dinov2_vectors(
    items: list[tuple[Any, Any, list[float]]],
    storage_root: Path,
    *,
    db_session=None,
    engine_label: str = "dinov2:client-browser",
) -> int:
    """Persist precomputed 384-dim DINOv2 vectors into Photo + RagVector/Chroma without PyTorch."""
    if not items:
        return 0
    from .db import IS_POSTGRES, VECTOR_DIM, RagVector, SessionLocal, Vector

    store_type = _active_store_type()
    own_db = db_session is None
    db = db_session or SessionLocal()
    added = 0
    try:
        pg_rows = []
        chroma_ids: list[str] = []
        chroma_embs: list[list[float]] = []
        chroma_docs: list[str] = []
        chroma_metas: list[dict[str, Any]] = []

        for model, photo, raw_vec in items:
            if not raw_vec or len(raw_vec) != VECTOR_DIM:
                continue
            arr = np.asarray(raw_vec, dtype=np.float32)
            norm = float(np.linalg.norm(arr))
            if norm <= 0.0:
                continue
            compact = [round(float(x), 6) for x in (arr / norm).tolist()]
            if not getattr(photo, "embedding_json", "") or getattr(photo, "embedding_engine", "") == "pillow-fallback":
                photo.embedding_json = json.dumps(compact)
                photo.embedding_engine = engine_label
                if IS_POSTGRES and Vector is not None and hasattr(photo, "embedding"):
                    photo.embedding = compact

            ai_cat = ""
            if getattr(model, "ai_metadata_json", ""):
                try:
                    ai_cat = str((json.loads(model.ai_metadata_json or "{}") or {}).get("category") or "")
                except Exception:
                    ai_cat = ""

            pmeta = {
                "doc_id": model.model_no,
                "photo_id": photo.id,
                "storage_path": photo.storage_path,
                "thumb_path": getattr(photo, "thumb_path", "") or "",
                "kind": "dinov2",
                "category": model.category or "",
                "ai_category": ai_cat,
            }

            if store_type == "pgvector":
                db.query(RagVector).filter(
                    RagVector.kind == "dinov2",
                    RagVector.doc_id == model.model_no,
                    RagVector.photo_id == photo.id,
                ).delete(synchronize_session=False)
                pg_rows.append(
                    RagVector(
                        kind="dinov2",
                        doc_id=model.model_no,
                        photo_id=photo.id,
                        storage_path=photo.storage_path,
                        thumb_path=getattr(photo, "thumb_path", "") or "",
                        child_kind="dinov2",
                        category=model.category or "",
                        ai_category=ai_cat,
                        content=f"{_IMG_FILE_PREFIX}{photo.storage_path}",
                        embedding_json=json.dumps(compact),
                        dim=len(compact),
                    )
                )
            else:
                chroma_ids.append(f"dinov2:{photo.id}")
                chroma_embs.append(compact)
                chroma_docs.append(f"{_IMG_FILE_PREFIX}{photo.storage_path}")
                chroma_metas.append(pmeta)
            added += 1

        if store_type == "pgvector" and pg_rows:
            db.add_all(pg_rows)
        db.commit()

        if store_type == "chroma" and chroma_ids:
            vs = _open_vectorstore("chroma", "dinov2", _build_dinov2_embeddings(storage_root))
            if vs is not None:
                vs._collection.upsert(
                    ids=chroma_ids,
                    embeddings=chroma_embs,
                    documents=chroma_docs,
                    metadatas=chroma_metas,
                )
        elif store_type == "faiss" and chroma_embs:
            # FAISS rebuilds cleanly from embedding fn if needed; hot matrix isn't used for FAISS
            pass
        _invalidate_store_caches(store_type, "dinov2")
        return added
    finally:
        if own_db:
            db.close()


def list_missing_dinov2(db_session, storage_root: Path, url_fn) -> dict[str, Any]:
    """Sync any DB Photo.embedding_json DINOv2 vectors missing from vector store, then list remaining photos."""
    from .db import VECTOR_DIM, Model, Photo

    store_type = _active_store_type()
    entry = _get_hot_matrix("dinov2", _build_dinov2_embeddings(storage_root), store_type=store_type)
    indexed_photo_ids: set[int] = set()
    indexed_doc_ids: set[str] = set()
    if entry and entry.get("metadatas"):
        for m in entry["metadatas"]:
            if not m:
                continue
            pid = m.get("photo_id")
            if pid is not None:
                try:
                    indexed_photo_ids.add(int(pid))
                except Exception:
                    pass
            elif m.get("doc_id"):
                indexed_doc_ids.add(str(m["doc_id"]))

    rows = (
        db_session.query(Model, Photo)
        .join(Photo, Photo.model_id == Model.id)
        .order_by(Model.id.desc(), Photo.sort_order.asc(), Photo.id.asc())
        .all()
    )
    to_sync: list[tuple[Any, Any, list[float]]] = []
    missing: list[dict[str, Any]] = []
    for model, photo in rows:
        eng = (photo.embedding_engine or "").lower()
        is_fallback = eng == "pillow-fallback"
        if not is_fallback and (photo.id in indexed_photo_ids or (model.model_no in indexed_doc_ids and not indexed_photo_ids)):
            continue
        # Check if Photo already holds a valid DINOv2 vector from upload/migration
        if not is_fallback and photo.embedding_json and ("dinov2" in eng or (eng == "" and ai.AI_ENGINE == "dinov2")):
            try:
                vec = json.loads(photo.embedding_json)
                if isinstance(vec, list) and len(vec) == VECTOR_DIM:
                    to_sync.append((model, photo, [float(x) for x in vec]))
                    continue
            except Exception:
                pass
        src = photo.thumb_path or photo.storage_path
        if src:
            missing.append(
                {
                    "model_no": model.model_no,
                    "photo_id": photo.id,
                    "photo_url": url_fn(src),
                }
            )

    synced = upsert_dinov2_vectors(to_sync, storage_root, db_session=db_session, engine_label="dinov2:synced") if to_sync else 0
    return {"synced": synced, "missing": missing, "total_missing": len(missing)}


def get_index_job_status() -> dict[str, Any]:
    with _job_lock:
        return {**_index_job, "errors": list(_index_job["errors"][-20:])}


def cancel_index_job() -> dict[str, Any]:
    with _job_lock:
        if _index_job["running"]:
            _index_job["cancelled"] = True
        return {**_index_job, "errors": list(_index_job["errors"][-20:])}


def start_background_index_job(
    storage_root: Path,
    *,
    vector_store: str = "chroma",
    extract_metadata: bool = True,
    llm_provider: str | None = None,
    only_missing_metadata: bool = True,
    reindex_dinov2: bool = True,
) -> dict[str, Any]:
    """Launch a resumable background job to enrich LLM metadata + index DINOv2, OpenCLIP, and Gemini embeddings."""
    with _job_lock:
        if _index_job["running"]:
            return {**_index_job, "already_running": True}
        _index_job.update(
            {
                "running": True,
                "cancelled": False,
                "phase": "starting",
                "vector_store": _active_store_type(vector_store),
                "total": 0,
                "processed": 0,
                "extracted": 0,
                "dinov2_indexed": 0,
                "visual_vectors_added": 0,
                "metadata_vectors_added": 0,
                "errors": [],
                "started_at": time.time(),
                "finished_at": None,
                "last_model_no": "",
            }
        )

    def _worker():
        from concurrent.futures import ThreadPoolExecutor
        from .db import IS_POSTGRES, VECTOR_DIM, Model, Photo, RagParentDoc, RagVector, SessionLocal, Vector

        db = SessionLocal()
        try:
            all_models = db.query(Model).order_by(Model.model_no.asc()).all()
            store_type = _active_store_type(vector_store)
            has_gemini_key = bool(_env("GEMINI_API_KEY"))
            server_dino = ai.server_vision_available()
            openclip_ready = _openclip_available()

            if only_missing_metadata:
                parent_doc_ids: set[str] = set()
                meta_vec_ids: set[str] = set()
                dino_vec_ids: set[str] = set()
                visual_vec_ids: set[str] = set()
                if store_type == "pgvector":
                    parent_doc_ids = {r[0] for r in db.query(RagParentDoc.doc_id).all()}
                    if has_gemini_key:
                        meta_vec_ids = {r[0] for r in db.query(RagVector.doc_id).filter(RagVector.kind == "metadata").all()}
                    if server_dino:
                        dino_vec_ids = {r[0] for r in db.query(RagVector.doc_id).filter(RagVector.kind == "dinov2").all()}
                    if openclip_ready:
                        visual_vec_ids = {r[0] for r in db.query(RagVector.doc_id).filter(RagVector.kind == "visual").all()}
                else:
                    parent_doc_ids = set(_load_parent_store().store.keys())

                photo_model_ids = {r[0] for r in db.query(Photo.model_id).distinct().all()}
                models = []
                for m in all_models:
                    has_photos = m.id in photo_model_ids
                    has_meta = bool((m.ai_metadata_json or "").strip())
                    needs_meta = extract_metadata and has_photos and not has_meta
                    needs_parent = m.model_no not in parent_doc_ids
                    needs_meta_vec = store_type == "pgvector" and has_gemini_key and m.model_no not in meta_vec_ids
                    needs_dino_vec = store_type == "pgvector" and server_dino and has_photos and m.model_no not in dino_vec_ids
                    needs_vis_vec = store_type == "pgvector" and openclip_ready and has_photos and m.model_no not in visual_vec_ids
                    if needs_meta or needs_parent or needs_meta_vec or needs_dino_vec or needs_vis_vec:
                        models.append(m)
            else:
                models = all_models

            with _job_lock:
                _index_job["total"] = len(models)
                _index_job["phase"] = "indexing"

            batch_size = 16
            for start in range(0, len(models), batch_size):
                with _job_lock:
                    if _index_job["cancelled"]:
                        _index_job["phase"] = "cancelled"
                        break

                chunk = models[start : start + batch_size]
                model_ids = [m.id for m in chunk]
                photos_rows = (
                    db.query(Photo)
                    .filter(Photo.model_id.in_(model_ids))
                    .order_by(Photo.sort_order.asc(), Photo.id.asc())
                    .all()
                )
                by_mid: dict[int, list[Photo]] = {m.id: [] for m in chunk}
                for p in photos_rows:
                    by_mid.setdefault(p.model_id, []).append(p)

                # Extract LLM metadata concurrently in bursts (preferring pre-generated thumbnails)
                if extract_metadata:
                    to_extract: list[tuple[Model, bytes]] = []
                    for m in chunk:
                        has_meta = bool((m.ai_metadata_json or "").strip())
                        if only_missing_metadata and has_meta:
                            continue
                        ps = by_mid.get(m.id, [])
                        if not ps:
                            continue
                        try:
                            t_path = getattr(ps[0], "thumb_path", "") or ""
                            local_thumb = (storage_root / t_path) if (t_path and not t_path.startswith("http")) else None
                            if local_thumb and local_thumb.is_file():
                                to_extract.append((m, local_thumb.read_bytes()))
                            else:
                                img = _open_fast_stored_image(t_path or ps[0].storage_path, storage_root)
                                buf = io.BytesIO()
                                img.save(buf, format="JPEG", quality=82)
                                to_extract.append((m, buf.getvalue()))
                        except Exception as exc:
                            with _job_lock:
                                _index_job["errors"].append({"model_no": m.model_no, "stage": "read_photo", "error": str(exc)})

                    if to_extract:
                        def _extract_one(pair: tuple[Model, bytes]):
                            m_obj, raw_b = pair
                            return m_obj, extract_image_metadata(raw_b, provider=llm_provider)

                        with ThreadPoolExecutor(max_workers=6) as pool:
                            futures = [pool.submit(_extract_one, item) for item in to_extract]
                            for fut, (m_obj, _) in zip(futures, to_extract):
                                try:
                                    _, meta_res = fut.result()
                                    m_obj.ai_metadata_json = json.dumps(meta_res, ensure_ascii=False)
                                    with _job_lock:
                                        _index_job["extracted"] += 1
                                except Exception as exc:
                                    with _job_lock:
                                        _index_job["errors"].append({"model_no": m_obj.model_no, "stage": "llm_metadata", "error": str(exc)})

                # Refresh DINOv2 photo vectors only when server/remote vision is available
                if reindex_dinov2 and server_dino:
                    pending_photos: list[tuple[Model, Photo, Image.Image]] = []
                    for m in chunk:
                        for p in by_mid.get(m.id, []):
                            if not p.embedding_json or p.embedding_engine == "pillow-fallback":
                                try:
                                    t_path = getattr(p, "thumb_path", "") or ""
                                    pending_photos.append((m, p, _open_fast_stored_image(t_path or p.storage_path, storage_root)))
                                except Exception as exc:
                                    with _job_lock:
                                        _index_job["errors"].append({"model_no": m.model_no, "stage": "photo_dinov2", "error": str(exc)})
                    for i in range(0, len(pending_photos), 32):
                        sub = pending_photos[i : i + 32]
                        try:
                            vecs = ai.embed_dinov2_batch([item[2] for item in sub])
                            for (_, p_obj, _), vec in zip(sub, vecs):
                                p_obj.embedding_json = json.dumps(vec)
                                p_obj.embedding_engine = f"dinov2:{ai.DINOV2_MODEL}"
                                if IS_POSTGRES and Vector is not None and hasattr(p_obj, "embedding") and len(vec) == VECTOR_DIM:
                                    p_obj.embedding = vec
                        except Exception as exc:
                            with _job_lock:
                                _index_job["errors"].append({"model_no": sub[0][0].model_no, "stage": "photo_dinov2", "error": str(exc)})

                pairs = [(m, by_mid.get(m.id, [])) for m in chunk]
                idx_res = index_models_rag(
                    pairs,
                    storage_root,
                    vector_store=vector_store,
                    extract_metadata=False,
                    db_session=db,
                    index_dinov2=server_dino,
                    reset_faiss=(start == 0 and not only_missing_metadata),
                )
                with _job_lock:
                    _index_job["processed"] += len(chunk)
                    _index_job["visual_vectors_added"] += int(idx_res.get("visual_vectors_added") or 0)
                    _index_job["dinov2_indexed"] += int(idx_res.get("dinov2_vectors_added") or 0)
                    _index_job["metadata_vectors_added"] += int(idx_res.get("metadata_vectors_added") or 0)
                    _index_job["last_model_no"] = chunk[-1].model_no if chunk else ""
                    if idx_res.get("errors"):
                        _index_job["errors"].extend(idx_res["errors"])

            with _job_lock:
                if _index_job["phase"] != "cancelled":
                    _index_job["phase"] = "done"
        except Exception as exc:
            with _job_lock:
                _index_job["phase"] = "error"
                _index_job["errors"].append({"model_no": "*", "stage": "job", "error": str(exc)})
        finally:
            db.close()
            with _job_lock:
                _index_job["running"] = False
                _index_job["finished_at"] = time.time()

    threading.Thread(target=_worker, daemon=True).start()
    return get_index_job_status()


def _score_from_chroma_distance(dist: float) -> float:
    return max(0.0, min(1.0, 1.0 - float(dist)))


def _score_from_faiss_distance(dist: float) -> float:
    d = max(0.0, float(dist))
    if d <= 2.0:
        return max(0.0, min(1.0, 1.0 - (d / 2.0)))
    return max(0.0, min(1.0, 1.0 / (1.0 + d)))


def _get_query_image_vectors(
    image_bytes: bytes,
    pil_img: Image.Image,
    crop_box: list[float] | None,
    *,
    need_openclip: bool,
    need_dinov2: bool,
) -> tuple[list[list[float]] | None, list[list[float]] | None]:
    """Compute & LRU-cache mirror-invariant OpenCLIP + DINOv2 query image vectors in parallel."""
    digest = hashlib.sha256(image_bytes).hexdigest()
    crop_key = json.dumps(crop_box) if crop_box else "full"
    cache_key = f"{digest}:{crop_key}:v2"
    cached = _lru_get(_img_vec_cache, cache_key)
    openclip_vecs = cached.get("openclip") if cached else None
    dinov2_vecs = cached.get("dinov2") if cached else None

    use_multiview = not (crop_box and len(crop_box) == 4)
    tasks: dict[str, Any] = {}
    with ThreadPoolExecutor(max_workers=2) as pool:
        if need_openclip and openclip_vecs is None and _openclip_available():
            tasks["openclip"] = pool.submit(_encode_image_openclip_views, pil_img, multi_view=use_multiview)
        if need_dinov2 and dinov2_vecs is None and ai.server_vision_available():
            tasks["dinov2"] = pool.submit(ai.embed_dinov2_views, pil_img, multi_view=use_multiview)
        if "openclip" in tasks:
            openclip_vecs = tasks["openclip"].result() or None
        if "dinov2" in tasks:
            dinov2_vecs = tasks["dinov2"].result() or None

    if openclip_vecs is not None or dinov2_vecs is not None:
        merged = dict(cached or {})
        if openclip_vecs is not None:
            merged["openclip"] = openclip_vecs
        if dinov2_vecs is not None:
            merged["dinov2"] = dinov2_vecs
        _lru_set(_img_vec_cache, cache_key, merged, maxsize=64)
    return openclip_vecs, dinov2_vecs


def enqueue_model_index(model_ids: list[int], storage_root: Path) -> None:
    """Compute embeddings and index newly uploaded models/photos in a background worker thread."""
    clean_ids = [int(mid) for mid in dict.fromkeys(model_ids) if mid]
    if not clean_ids:
        return

    def _bg():
        from .db import IS_POSTGRES, VECTOR_DIM, Model, Photo, SessionLocal, Vector

        db = SessionLocal()
        try:
            models = db.query(Model).filter(Model.id.in_(clean_ids)).all()
            if not models:
                return
            photos_rows = (
                db.query(Photo)
                .filter(Photo.model_id.in_(clean_ids))
                .order_by(Photo.sort_order.asc(), Photo.id.asc())
                .all()
            )
            by_mid: dict[int, list[Photo]] = {m.id: [] for m in models}
            pending_photos: list[Photo] = []
            for p in photos_rows:
                by_mid.setdefault(p.model_id, []).append(p)
                if not p.embedding_json or p.embedding_engine == "pillow-fallback":
                    pending_photos.append(p)

            if pending_photos and ai.server_vision_available():
                for i in range(0, len(pending_photos), 16):
                    sub = pending_photos[i : i + 16]
                    imgs = []
                    valid_sub = []
                    for p in sub:
                        try:
                            imgs.append(_open_fast_stored_image(p.thumb_path or p.storage_path, storage_root))
                            valid_sub.append(p)
                        except Exception:
                            pass
                    if imgs:
                        try:
                            vecs = ai.embed_dinov2_batch(imgs)
                            for p_obj, vec in zip(valid_sub, vecs):
                                p_obj.embedding_json = json.dumps(vec)
                                p_obj.embedding_engine = f"dinov2:{ai.DINOV2_MODEL}"
                                if IS_POSTGRES and Vector is not None and hasattr(p_obj, "embedding") and len(vec) == VECTOR_DIM:
                                    p_obj.embedding = vec
                            db.commit()
                        except Exception:
                            pass
            pairs = [(m, by_mid.get(m.id, [])) for m in models]
            index_models_rag(pairs, storage_root, db_session=db)
        except Exception:
            pass
        finally:
            db.close()

    threading.Thread(target=_bg, daemon=True).start()


def search_multivector(
    storage_root: Path,
    *,
    image_bytes: bytes | None = None,
    query_text: str = "",
    vector_store: str | None = None,
    mode: str = "hybrid",
    preset: str = "balanced",
    llm_provider: str | None = None,
    category: str = "",
    maker: str = "",
    min_cost: float | None = None,
    max_cost: float | None = None,
    min_score: float = 0.0,
    crop_box: list[float] | None = None,
    smart_query: bool = True,
    rerank: bool = False,
    source_model_no: str = "",
    top_k: int = 12,
    query_dinov2_vecs: list[list[float]] | None = None,
    exclude_model_no: str = "",
    exclude_photo_id: int | None = None,
    exclude_query_image: bool = False,
) -> dict[str, Any]:
    """Run high-speed multi-signal hybrid search (DINOv2 + OpenCLIP + Gemini Metadata + Lexical + RRF + LLM Re-rank)."""
    t_start = time.perf_counter()
    _, _, MultiVectorRetriever, _ = _import_langchain()
    store_type = _active_store_type(vector_store)
    parent_store = _load_parent_store()
    chosen_mode = (mode or "hybrid").lower()
    chosen_preset = (preset or "balanced").lower()
    if chosen_preset not in SEARCH_PRESETS:
        chosen_preset = "balanced"

    query_metadata: dict[str, Any] | None = None
    warnings: list[str] = []

    # Prepare optional cropped query image
    effective_img_bytes = image_bytes
    pil_query_img: Image.Image | None = None
    if image_bytes:
        try:
            with Image.open(io.BytesIO(image_bytes)) as raw_im:
                raw_im.load()
                rgb = raw_im.convert("RGB")
                if crop_box and len(crop_box) == 4:
                    rgb = ai.crop_normalized(rgb, crop_box)
                    buf = io.BytesIO()
                    rgb.save(buf, format="JPEG", quality=88)
                    effective_img_bytes = buf.getvalue()
                pil_query_img = rgb
        except Exception:
            pil_query_img = None

    query_analysis = analyze_search_query(query_text.strip(), use_llm=smart_query) if query_text.strip() else analyze_search_query("", use_llm=False)

    af = query_analysis.get("filters") or {}
    eff_category = category.strip()
    eff_min_cost = min_cost if min_cost is not None else af.get("min_cost")
    eff_max_cost = max_cost if max_cost is not None else af.get("max_cost")

    # Add LLM-inferred attributes (category, colors, motifs, work_type) as soft lexical boost terms
    soft_terms = list(query_analysis.get("expanded_terms") or [])
    for extra in [af.get("category"), af.get("work_type"), *(af.get("colors") or []), *(af.get("motifs") or [])]:
        for tok in re.findall(r"[a-z0-9]+", str(extra or "").lower()):
            if len(tok) >= 2 and tok not in soft_terms:
                soft_terms.append(tok)

    # 1. Lexical & faceted filtering from cached docstore (<1ms)
    lexical_scores, eligible_ids, matched_attrs = _score_lexical_and_filters(
        parent_store,
        soft_terms,
        category=eff_category,
        maker=maker.strip(),
        min_cost=eff_min_cost,
        max_cost=eff_max_cost,
        raw_query=query_text.strip(),
    )
    has_facet_filter = bool(eff_category or maker.strip() or eff_min_cost is not None or eff_max_cost is not None)

    excluded_photo_ids: set[int] = set()
    excluded_doc_ids: set[str] = set()
    if exclude_photo_id is not None:
        excluded_photo_ids.add(int(exclude_photo_id))
    if exclude_model_no and exclude_model_no.strip():
        excluded_doc_ids.add(exclude_model_no.strip())

    exact_hash_ids: set[str] = set()
    if image_bytes and not crop_box:
        try:
            img_digest = hashlib.sha256(image_bytes).hexdigest()
            now_mono = time.monotonic()
            with _cache_lock:
                sha_fresh = bool(_sha256_cache["map"]) and (now_mono - float(_sha256_cache.get("checked_at") or 0.0)) < _CACHE_TTL_SECONDS
                sha_map = _sha256_cache["map"] if sha_fresh else None
            if sha_map is None:
                from .db import Model as _Model, Photo as _Photo, SessionLocal as _SessionLocal

                fresh_map: dict[str, list[tuple[str, int]]] = {}
                _hdb = _SessionLocal()
                try:
                    h_rows = (
                        _hdb.query(_Photo.image_sha256, _Model.model_no, _Photo.id)
                        .join(_Photo, _Photo.model_id == _Model.id)
                        .filter(_Photo.image_sha256 != "")
                        .all()
                    )
                    for digest_val, m_no, ph_id in h_rows:
                        if digest_val and m_no:
                            fresh_map.setdefault(str(digest_val), []).append((str(m_no), int(ph_id)))
                finally:
                    _hdb.close()
                with _cache_lock:
                    _sha256_cache["map"] = fresh_map
                    _sha256_cache["checked_at"] = now_mono
                sha_map = fresh_map
            for m_no, ph_id in sha_map.get(img_digest, ()):
                exact_hash_ids.add(m_no)
                if exclude_query_image:
                    excluded_doc_ids.add(m_no)
                    excluded_photo_ids.add(ph_id)
        except Exception:
            exact_hash_ids = set()

    def _run_faiss_or_chroma(kind: str, embedding_fn, q_vec: list[float] | None, q_str: str) -> tuple[dict[str, float], dict[str, dict[str, Any]]]:
        if store_type in {"chroma", "pgvector"} and q_vec is not None:
            return _search_hot_matrix(
                kind,
                embedding_fn,
                q_vec,
                eligible_ids=eligible_ids,
                has_facet_filter=has_facet_filter,
                k=top_k,
                store_type=store_type,
                exclude_photo_ids=excluded_photo_ids,
                exclude_doc_ids=excluded_doc_ids,
            )
        vs = _open_vectorstore(store_type, kind, embedding_fn)
        if vs is None:
            return {}, {}
        retriever = MultiVectorRetriever(vectorstore=vs, docstore=parent_store, id_key="doc_id")
        fetch_k = max(top_k * 25, 300)
        hits = retriever.vectorstore.similarity_search_with_score(q_str, k=fetch_k)
        best: dict[str, float] = {}
        best_photo: dict[str, dict[str, Any]] = {}
        for doc, raw_score in hits:
            doc_id = doc.metadata.get("doc_id")
            if not doc_id or doc_id in excluded_doc_ids:
                continue
            pid = doc.metadata.get("photo_id")
            if pid is not None and int(pid) in excluded_photo_ids:
                continue
            if has_facet_filter and (not eligible_ids or doc_id not in eligible_ids):
                continue
            sim = _score_from_chroma_distance(raw_score) if store_type == "chroma" else _score_from_faiss_distance(raw_score)
            if doc_id not in best or sim > best[doc_id]:
                best[doc_id] = sim
                if doc.metadata.get("storage_path"):
                    best_photo[doc_id] = {
                        "photo_id": doc.metadata.get("photo_id"),
                        "storage_path": doc.metadata.get("storage_path", ""),
                        "thumb_path": doc.metadata.get("thumb_path", ""),
                    }
        return best, best_photo

    need_openclip = chosen_mode in {"hybrid", "openclip"} and _openclip_available() and bool(pil_query_img is not None or query_analysis.get("visual_query"))
    need_dinov2 = chosen_mode in {"hybrid", "dinov2", "openclip"} and bool(pil_query_img is not None or query_dinov2_vecs)
    # Only run Gemini Vision metadata extraction when semantic/LLM mode is explicitly requested.
    # For fast visual searches (exact / balanced), DINOv2 + OpenCLIP already dominate accuracy and run in <50ms.
    need_meta_branch = chosen_mode == "multivector_llm" or (
        chosen_mode == "hybrid" and (chosen_preset == "semantic" or bool(query_text.strip()))
    )

    # Only include Gemini metadata collection in hybrid fusion once at least 25% of models have rich AI tags,
    # otherwise a handful of enriched models (like Model 800 alone) unfairly win RRF Rank #1 on every query.
    enriched_count = sum(
        1 for d in parent_store.store.values() if bool((getattr(d, "metadata", {}) or {}).get("ai_metadata"))
    )
    min_meta_coverage = max(20, len(parent_store.store) // 4)
    meta_ready = False
    if need_meta_branch and _env("GEMINI_API_KEY"):
        if store_type in {"chroma", "pgvector"}:
            m_entry = _get_hot_matrix("metadata", _build_gemini_embeddings(), store_type=store_type)
            meta_ready = bool(m_entry and m_entry["count"] >= min_meta_coverage and enriched_count >= min_meta_coverage)
        else:
            meta_ready = (_faiss_dir("metadata") / "index.faiss").exists() and enriched_count >= min_meta_coverage

    # Reuse parent_store ai_metadata if query is from an existing catalogue model (0ms!)
    reused_meta: dict[str, Any] | None = None
    if source_model_no and not crop_box:
        p_entry = parent_store.mget([source_model_no.strip()])[0]
        if p_entry is not None:
            cand_ai = (p_entry.metadata or {}).get("ai_metadata") or {}
            if cand_ai:
                reused_meta = cand_ai

    openclip_scores: dict[str, float] = {}
    dinov2_scores: dict[str, float] = {}
    semantic_scores: dict[str, float] = {}
    matched_photos: dict[str, dict[str, Any]] = {}

    # 2-4. Run visual embeddings + LLM query metadata + Gemini embeddings IN PARALLEL
    def _task_image_vecs():
        o_qvec, d_qvec = (None, None)
        if pil_query_img is not None and image_bytes is not None:
            o_qvec, d_qvec = _get_query_image_vectors(
                image_bytes,
                pil_query_img,
                crop_box,
                need_openclip=need_openclip,
                need_dinov2=need_dinov2 and not query_dinov2_vecs,
            )
        if d_qvec is None and query_dinov2_vecs:
            d_qvec = query_dinov2_vecs
        return o_qvec, d_qvec

    def _task_query_metadata():
        if reused_meta is not None:
            return reused_meta
        if not (need_meta_branch and effective_img_bytes):
            return None
        if not (meta_ready or chosen_mode == "multivector_llm"):
            return None
        if not (_env("GEMINI_API_KEY") or _env("XAI_API_KEY")):
            return None
        return extract_image_metadata(effective_img_bytes, provider=llm_provider)

    with ThreadPoolExecutor(max_workers=3) as pool:
        fut_img = pool.submit(_task_image_vecs)
        fut_clip_txt = (
            pool.submit(_encode_text_openclip, query_analysis["visual_query"])
            if (need_openclip and pil_query_img is None and query_analysis.get("visual_query"))
            else None
        )
        fut_qmeta = pool.submit(_task_query_metadata)

        openclip_qvec, dinov2_qvec = fut_img.result()
        if openclip_qvec is None and fut_clip_txt is not None:
            openclip_qvec = fut_clip_txt.result()
        try:
            query_metadata = fut_qmeta.result()
        except Exception as exc:
            warnings.append(f"Vision LLM metadata skipped: {exc}")
            query_metadata = None

    semantic_query = (query_analysis.get("semantic_query") or query_text).strip()
    if query_metadata:
        subj = query_metadata.get("subject", "")
        llm_text = (
            f"{subj} {subj} {query_metadata.get('shape_layout', '')} "
            f"{query_metadata.get('name', '')} {query_metadata.get('category', '')} "
            f"{query_metadata.get('work_type', '')} {query_metadata.get('material', '')} "
            f"{' '.join(query_metadata.get('colors') or [])} "
            f"{' '.join(query_metadata.get('motifs') or [])} "
            f"{query_metadata.get('description', '')}"
        ).strip()
        semantic_query = f"{semantic_query} {llm_text}".strip()
        if not query_text.strip():
            _meta_stop = {
                "with", "and", "the", "for", "from", "into", "that", "this",
                "hand", "work", "embroidery", "embroidered", "bead", "beads",
                "beaded", "beadwork", "sequin", "sequins", "accent", "accents",
                "trim", "fabric", "base", "patch", "motif", "motifs", "design",
                "pattern", "applique", "silhouette", "cutout", "style",
                "crafted", "handcrafted",
            }
            meta_terms: list[str] = []
            for src_val in [
                subj,
                *(query_metadata.get("motifs") or []),
                *(query_metadata.get("colors") or []),
            ]:
                for tok in re.findall(r"[a-z0-9]+", str(src_val or "").lower()):
                    if len(tok) >= 3 and tok not in _meta_stop and tok not in meta_terms:
                        meta_terms.append(tok)
            if not meta_terms and query_metadata.get("work_type"):
                for tok in re.findall(r"[a-z0-9]+", str(query_metadata.get("work_type") or "").lower()):
                    if len(tok) >= 3 and tok not in _meta_stop and tok not in meta_terms:
                        meta_terms.append(tok)
            if meta_terms:
                m_lex, _, m_attrs = _score_lexical_and_filters(
                    parent_store,
                    meta_terms[:8],
                    category=eff_category,
                    maker=maker.strip(),
                    min_cost=eff_min_cost,
                    max_cost=eff_max_cost,
                    raw_query="",
                )
                lexical_scores.update(m_lex)
                for doc_k, attrs in m_attrs.items():
                    if attrs:
                        matched_attrs[doc_k] = attrs

    # Run hot matrix lookups + optional Gemini text embedding in parallel
    with ThreadPoolExecutor(max_workers=3) as pool:
        fut_oc = (
            pool.submit(_run_faiss_or_chroma, "visual", _build_openclip_embeddings(storage_root), openclip_qvec, query_analysis.get("visual_query") or "")
            if (need_openclip and openclip_qvec is not None)
            else None
        )
        fut_dn = (
            pool.submit(_run_faiss_or_chroma, "dinov2", _build_dinov2_embeddings(storage_root), dinov2_qvec, "")
            if (need_dinov2 and dinov2_qvec is not None)
            else None
        )
        fut_gm = None
        if need_meta_branch and semantic_query and (meta_ready or chosen_mode == "multivector_llm"):
            if _env("GEMINI_API_KEY"):
                def _run_meta():
                    q_vec = _encode_text_gemini_cached(semantic_query)
                    return _run_faiss_or_chroma("metadata", _build_gemini_embeddings(), q_vec, semantic_query)

                fut_gm = pool.submit(_run_meta)
            elif chosen_mode == "multivector_llm":
                warnings.append("GEMINI_API_KEY is required for gemini-embedding-001 search.")

        if fut_oc is not None:
            openclip_scores, ph = fut_oc.result()
            matched_photos.update(ph)
        if fut_dn is not None:
            try:
                dinov2_scores, dph = fut_dn.result()
                for k_id, v_ph in dph.items():
                    if k_id not in matched_photos or dinov2_scores.get(k_id, 0) > openclip_scores.get(k_id, 0):
                        matched_photos[k_id] = v_ph
            except Exception as exc:
                warnings.append(f"DINOv2 vector search skipped: {exc}")
        if fut_gm is not None:
            try:
                semantic_scores, _ = fut_gm.result()
            except Exception as exc:
                warnings.append(f"gemini-embedding-001 search skipped: {exc}")

    if exclude_query_image:
        exact_hash_ids = set()

    # 5. Multi-signal RRF + Calibrated Weighted Fusion
    has_visual_query = bool(pil_query_img is not None or query_dinov2_vecs)
    is_image_only = has_visual_query and not query_text.strip()
    preset_table = IMAGE_ONLY_PRESETS if is_image_only else SEARCH_PRESETS
    base_weights = dict(preset_table[chosen_preset])
    if chosen_mode == "openclip":
        base_weights = {"dinov2": 0.48 if dinov2_scores else 0.0, "openclip": 0.52, "metadata": 0.0, "lexical": 0.0}
    elif chosen_mode == "multivector_llm":
        base_weights = {"dinov2": 0.0, "openclip": 0.0, "metadata": 0.80, "lexical": 0.20}

    for eid in exact_hash_ids:
        if eid in excluded_doc_ids:
            continue
        if dinov2_scores or not openclip_scores:
            dinov2_scores[eid] = 1.0
        if openclip_scores:
            openclip_scores[eid] = 1.0

    for ex_id in excluded_doc_ids:
        dinov2_scores.pop(ex_id, None)
        openclip_scores.pop(ex_id, None)
        semantic_scores.pop(ex_id, None)
        lexical_scores.pop(ex_id, None)
        eligible_ids.discard(ex_id)

    signals = {
        "dinov2": dinov2_scores,
        "openclip": openclip_scores,
        "metadata": semantic_scores,
        "lexical": lexical_scores,
    }
    active_signals = {k: v for k, v in signals.items() if v and base_weights.get(k, 0) > 0}

    def _signal_stats(s_map: dict[str, float], min_sd: float) -> tuple[float, float] | None:
        if len(s_map) < 8:
            return None
        arr = np.fromiter(s_map.values(), dtype=np.float32)
        return float(arr.mean()), max(float(arr.std()), min_sd)

    dino_stats = _signal_stats(dinov2_scores, 0.05)
    clip_stats = _signal_stats(openclip_scores, 0.04)
    meta_stats = _signal_stats(semantic_scores, 0.03)

    def _calibrate_visual(raw: float, stats: tuple[float, float] | None) -> float:
        if raw <= 0.0:
            return 0.0
        if stats is None:
            return raw
        if raw >= 0.93:
            return raw
        mu, sd = stats
        cal = 0.58 + 0.11 * ((raw - mu) / sd)
        return max(0.0, min(0.92, cal))

    rrf_ranks: dict[str, dict[str, int]] = {}
    for s_name, s_map in active_signals.items():
        ordered = sorted(s_map.items(), key=lambda x: (-x[1], x[0]))
        rrf_ranks[s_name] = {doc_id: idx + 1 for idx, (doc_id, _) in enumerate(ordered)}

    all_ids = sorted(set().union(*[set(v.keys()) for v in active_signals.values()]) | exact_hash_ids) if (active_signals or exact_hash_ids) else []
    if has_facet_filter and not all_ids and eligible_ids and not query_text.strip() and not image_bytes:
        all_ids = sorted(eligible_ids)

    fused: list[tuple[str, float, float, float, float, float]] = []
    if is_image_only and chosen_mode == "hybrid":
        # Image-only search: fuse calibrated visual signals fairly so un-enriched models are never penalized,
        # then apply metadata & lexical solely as a bounded positive tie-breaker when a model matches strongly.
        vis_signals = {k: v for k, v in active_signals.items() if k in {"dinov2", "openclip"}}
        if vis_signals:
            vis_total_w = sum(base_weights[k] for k in vis_signals) or 1.0
            max_vis_rrf = sum((base_weights[s] / vis_total_w) / 41.0 for s in vis_signals) or 1.0
            meta_cap = base_weights.get("metadata", 0.06)
            lex_cap = base_weights.get("lexical", 0.04)
            meta_mu = meta_stats[0] if meta_stats else 0.76
            meta_sd = meta_stats[1] if meta_stats else 0.03
            for doc_id in all_ids:
                if has_facet_filter and doc_id not in eligible_ids:
                    continue
                d_sc = dinov2_scores.get(doc_id, 0.0)
                o_sc = openclip_scores.get(doc_id, 0.0)
                m_sc = semantic_scores.get(doc_id, 0.0)
                l_sc = lexical_scores.get(doc_id, 0.0)

                d_cal = _calibrate_visual(d_sc, dino_stats)
                o_cal = _calibrate_visual(o_sc, clip_stats)
                vis_weighted = (
                    (base_weights["dinov2"] * d_cal if "dinov2" in vis_signals else 0.0)
                    + (base_weights["openclip"] * o_cal if "openclip" in vis_signals else 0.0)
                ) / vis_total_w

                vis_rrf = sum(
                    (base_weights[s] / vis_total_w) / (40.0 + rrf_ranks[s][doc_id])
                    for s in vis_signals
                    if doc_id in rrf_ranks[s]
                )
                vis_rrf_norm = vis_rrf / max_vis_rrf
                vis_combined = 0.85 * vis_weighted + 0.15 * vis_rrf_norm

                # Positive-only centered bonus (0 when un-enriched or average, up to meta_cap+lex_cap for strong motif match)
                m_bonus = 0.0
                if m_sc > meta_mu and meta_cap > 0:
                    m_bonus = min(meta_cap, meta_cap * max(0.0, (m_sc - meta_mu) / (2.5 * meta_sd)))
                l_bonus = lex_cap * min(1.0, l_sc) if l_sc > 0 else 0.0

                combined = min(1.0, vis_combined + m_bonus + l_bonus)
                if d_sc == 0.0 and o_sc == 0.0 and (m_sc > meta_mu or l_sc > 0.0):
                    unindexed_floor = min(
                        0.65,
                        (0.45 * max(0.0, (m_sc - meta_mu) / (2.0 * meta_sd)) if m_sc > meta_mu else 0.0)
                        + (0.25 * min(1.0, l_sc) if l_sc > 0.0 else 0.0),
                    )
                    combined = max(combined, unindexed_floor)
                if doc_id in exact_hash_ids:
                    combined = 1.0
                if combined < float(min_score or 0.0):
                    continue
                fused.append((doc_id, combined, o_sc, m_sc, d_sc, l_sc))
        else:
            # Fallback if no visual signals were produced (e.g. browser DINOv2 timed out & no remote worker)
            total_w = sum(base_weights[k] for k in active_signals) or 1.0
            max_rrf_sum = sum((base_weights[s] / total_w) / 41.0 for s in active_signals) or 1.0
            for doc_id in all_ids:
                if has_facet_filter and doc_id not in eligible_ids:
                    continue
                m_sc = semantic_scores.get(doc_id, 0.0)
                l_sc = lexical_scores.get(doc_id, 0.0)
                weighted_sim = (
                    (base_weights["metadata"] * m_sc if "metadata" in active_signals else 0.0)
                    + (base_weights["lexical"] * l_sc if "lexical" in active_signals else 0.0)
                ) / total_w
                rrf_raw = sum(
                    (base_weights[s] / total_w) / (40.0 + rrf_ranks[s][doc_id])
                    for s in active_signals
                    if doc_id in rrf_ranks[s]
                )
                combined = 0.80 * weighted_sim + 0.20 * (rrf_raw / max_rrf_sum)
                if doc_id in exact_hash_ids:
                    combined = 1.0
                if combined < float(min_score or 0.0):
                    continue
                fused.append((doc_id, combined, 0.0, m_sc, 0.0, l_sc))
    else:
        q_text_low = (query_text or "").strip().lower()
        total_w = sum(base_weights[k] for k in active_signals) or 1.0
        max_rrf_sum = sum((base_weights[s] / total_w) / 41.0 for s in active_signals) or 1.0
        for doc_id in all_ids:
            if has_facet_filter and doc_id not in eligible_ids:
                continue
            d_sc = dinov2_scores.get(doc_id, 0.0)
            o_sc = openclip_scores.get(doc_id, 0.0)
            m_sc = semantic_scores.get(doc_id, 0.0)
            l_sc = lexical_scores.get(doc_id, 0.0)

            d_cal = _calibrate_visual(d_sc, dino_stats)
            o_cal = _calibrate_visual(o_sc, clip_stats)
            weighted_sim = (
                (base_weights["dinov2"] * d_cal if "dinov2" in active_signals else 0.0)
                + (base_weights["openclip"] * o_cal if "openclip" in active_signals else 0.0)
                + (base_weights["metadata"] * m_sc if "metadata" in active_signals else 0.0)
                + (base_weights["lexical"] * l_sc if "lexical" in active_signals else 0.0)
            ) / total_w

            rrf_raw = sum(
                (base_weights[s] / total_w) / (40.0 + rrf_ranks[s][doc_id])
                for s in active_signals
                if doc_id in rrf_ranks[s]
            )
            rrf_norm = rrf_raw / max_rrf_sum
            combined = 0.80 * weighted_sim + 0.20 * rrf_norm
            if not has_visual_query and q_text_low:
                if q_text_low == doc_id.lower():
                    combined = max(combined, 0.99)
                elif l_sc >= 0.95:
                    combined = max(combined, 0.88)
            if doc_id in exact_hash_ids:
                combined = 1.0
            if combined < float(min_score or 0.0):
                continue
            fused.append((doc_id, combined, o_sc, m_sc, d_sc, l_sc))

    fused.sort(key=lambda item: (item[1], 1 if item[0] in exact_hash_ids else 0, item[3], item[5], item[4], item[2]), reverse=True)
    pool_limit = max(top_k, 24 if rerank else top_k)
    if rerank and len(fused) > 8:
        # Build a diverse rerank pool: top visual/hybrid hits + top semantic & lexical matches so cropped/semantic hits get inspected.
        by_id = {item[0]: item for item in fused}
        chosen_ids: list[str] = []
        seen_pool: set[str] = set()
        vis_take = max(14, pool_limit - 10)
        for item in fused[:vis_take]:
            chosen_ids.append(item[0])
            seen_pool.add(item[0])
        if semantic_scores:
            meta_top = sorted(semantic_scores.items(), key=lambda x: x[1], reverse=True)[:10]
            added_meta = 0
            for doc_id, _ in meta_top:
                if doc_id in by_id and doc_id not in seen_pool:
                    chosen_ids.append(doc_id)
                    seen_pool.add(doc_id)
                    added_meta += 1
                    if added_meta >= 6 or len(chosen_ids) >= pool_limit:
                        break
        if lexical_scores and len(chosen_ids) < pool_limit:
            lex_top = sorted(lexical_scores.items(), key=lambda x: x[1], reverse=True)[:8]
            added_lex = 0
            for doc_id, _ in lex_top:
                if doc_id in by_id and doc_id not in seen_pool:
                    chosen_ids.append(doc_id)
                    seen_pool.add(doc_id)
                    added_lex += 1
                    if added_lex >= 4 or len(chosen_ids) >= pool_limit:
                        break
        for item in fused:
            if len(chosen_ids) >= pool_limit:
                break
            if item[0] not in seen_pool:
                chosen_ids.append(item[0])
                seen_pool.add(item[0])
        candidate_pool = [by_id[cid] for cid in chosen_ids]
    else:
        candidate_pool = fused[:pool_limit]

    parent_docs = parent_store.mget([item[0] for item in candidate_pool]) if candidate_pool else []
    hits = []
    for (doc_id, score, o_score, m_score, d_score, l_score), pdoc in zip(candidate_pool, parent_docs):
        pmeta = pdoc.metadata if pdoc is not None else {}
        ph_info = matched_photos.get(doc_id) or {}
        visual_best = max(d_score, o_score)
        hits.append(
            {
                "model_no": doc_id,
                "score": round(score, 6),
                "match_pct": round(score * 100, 1),
                "visual_score": round(visual_best, 4),
                "openclip_score": round(o_score, 4),
                "dinov2_score": round(d_score, 4),
                "metadata_score": round(m_score, 4),
                "lexical_score": round(l_score, 4),
                "matched_attrs": matched_attrs.get(doc_id, []),
                "matched_photo_id": ph_info.get("photo_id"),
                "matched_photo_path": ph_info.get("storage_path", ""),
                "matched_thumb_path": ph_info.get("thumb_path", ""),
                "match_reason": "",
                "llm_score": None,
                "parent_doc": pmeta,
            }
        )

    t_retrieval_ms = round((time.perf_counter() - t_start) * 1000)

    # 6. Optional Vision LLM Re-ranking & Match Explanation
    reranked = False
    t_rerank_start = time.perf_counter()
    if rerank and hits:
        rerank_n = min(24, max(top_k, 24), len(hits))
        rerank_map, rr_warn = _rerank_hits_with_llm(
            storage_root,
            hits,
            query_image=pil_query_img,
            query_text=query_text.strip(),
            query_metadata=query_metadata,
            top_n=rerank_n,
        )
        if rr_warn:
            warnings.append(rr_warn)
        if rerank_map:
            reranked = True
            head = hits[:rerank_n]
            tail = hits[rerank_n:]
            for h in head:
                rr = rerank_map.get(h["model_no"])
                exact_vis = max(float(h.get("dinov2_score") or 0.0), float(h.get("openclip_score") or 0.0))
                if rr:
                    llm_s = rr["llm_score"]
                    blended = 0.55 * llm_s + 0.45 * h["score"]
                    if llm_s >= 0.88:
                        blended = max(blended, llm_s)
                    elif llm_s >= 0.75:
                        blended = max(blended, 0.75)
                    # Never let LLM thumbnail reranking downgrade an exact or near-exact visual match.
                    if exact_vis >= 0.88:
                        blended = max(blended, exact_vis)
                    if exact_vis >= 0.94 or h["model_no"] in exact_hash_ids:
                        blended = max(blended, 0.96 if exact_vis >= 0.94 else 0.98)
                    h["llm_score"] = round(llm_s, 4)
                    h["match_reason"] = rr["reason"]
                    h["score"] = round(blended, 6)
                    h["match_pct"] = round(blended * 100, 1)
            head.sort(
                key=lambda item: (
                    item["score"],
                    1 if item["model_no"] in exact_hash_ids else 0,
                    item["llm_score"] if item.get("llm_score") is not None else -1.0,
                    item["metadata_score"],
                    item["lexical_score"],
                ),
                reverse=True,
            )
            if tail and head:
                min_head = head[-1]["score"]
                for th in tail:
                    if th["score"] >= min_head:
                        th["score"] = round(max(0.0, min_head - 0.005), 6)
                        th["match_pct"] = round(th["score"] * 100, 1)
            hits = head + tail
    t_rerank_ms = round((time.perf_counter() - t_rerank_start) * 1000) if rerank else 0

    hits = hits[:top_k]

    return {
        "vector_store": store_type,
        "mode": chosen_mode,
        "preset": chosen_preset,
        "reranked": reranked,
        "dinov2_query_used": bool(dinov2_qvec),
        "query_metadata": query_metadata,
        "query_analysis": query_analysis,
        "warnings": warnings,
        "timing_ms": {
            "retrieval": t_retrieval_ms,
            "rerank": t_rerank_ms,
            "total": round((time.perf_counter() - t_start) * 1000),
        },
        "hits": hits,
    }


def warmup_caches(storage_root: Path) -> None:
    """Pre-load lightweight parent docstore and vector hot matrices into RAM (no PyTorch)."""
    store_type = _active_store_type()
    try:
        _load_parent_store()
    except Exception:
        pass
    try:
        _get_hot_matrix("dinov2", _build_dinov2_embeddings(storage_root), store_type=store_type)
        if _openclip_available():
            _get_hot_matrix("visual", _build_openclip_embeddings(storage_root), store_type=store_type)
        if _env("GEMINI_API_KEY"):
            _get_hot_matrix("metadata", _build_gemini_embeddings(), store_type=store_type)
    except Exception:
        pass


def warmup_models(storage_root: Path) -> None:
    """Pre-load docstore, optional local AI models, and hot matrix caches into RAM."""
    if not ai.is_remote_worker_enabled():
        try:
            _load_openclip()
        except Exception:
            pass
        try:
            ai._load_dinov2()
        except Exception:
            pass
    warmup_caches(storage_root)


def rag_status(storage_root: Path) -> dict[str, Any]:
    """Report configuration and indexed counts for pgvector, ChromaDB, FAISS, OpenCLIP, DINOv2, Gemini, and Grok."""
    store_type = _active_store_type()
    chroma_visual_count = 0
    chroma_dinov2_count = 0
    chroma_meta_count = 0
    pg_visual_count = 0
    pg_dinov2_count = 0
    pg_meta_count = 0

    if store_type == "pgvector":
        counts = _pgvector_counts()
        pg_visual_count = counts.get("visual", 0)
        pg_dinov2_count = counts.get("dinov2", 0)
        pg_meta_count = counts.get("metadata", 0)
        chroma_visual_count = pg_visual_count
        chroma_dinov2_count = pg_dinov2_count
        chroma_meta_count = pg_meta_count
        with _cache_lock:
            cached_store = _docstore_cache.get("store") if _docstore_cache.get("path") == "pgvector" else None
        if cached_store is not None:
            parent_cached_count = len(cached_store.store)
            enriched_models = sum(
                1 for doc in cached_store.store.values()
                if (getattr(doc, "metadata", {}) or {}).get("ai_metadata")
            )
        else:
            parent_cached_count, enriched_models = _pgvector_parent_counts()
    else:
        parent_store = _load_parent_store()
        parent_cached_count = len(parent_store.store)
        enriched_models = sum(
            1 for doc in parent_store.store.values()
            if (getattr(doc, "metadata", {}) or {}).get("ai_metadata")
        )
        try:
            v_chroma = _open_vectorstore("chroma", "visual", _build_openclip_embeddings(storage_root))
            chroma_visual_count = v_chroma._collection.count() if v_chroma is not None else 0
        except Exception:
            pass
        try:
            d_chroma = _open_vectorstore("chroma", "dinov2", _build_dinov2_embeddings(storage_root))
            chroma_dinov2_count = d_chroma._collection.count() if d_chroma is not None else 0
        except Exception:
            pass
        if _env("GEMINI_API_KEY"):
            try:
                m_chroma = _open_vectorstore("chroma", "metadata", _build_gemini_embeddings())
                chroma_meta_count = m_chroma._collection.count() if m_chroma is not None else 0
            except Exception:
                pass

    faiss_visual_ready = (_faiss_dir("visual") / "index.faiss").exists()
    faiss_dinov2_ready = (_faiss_dir("dinov2") / "index.faiss").exists()
    faiss_meta_ready = (_faiss_dir("metadata") / "index.faiss").exists()

    return {
        "vector_store": store_type,
        "remote_ai_worker_enabled": ai.is_remote_worker_enabled(),
        "server_vision_available": ai.server_vision_available(),
        "metadata_llm": _env("METADATA_LLM", "gemini").lower(),
        "gemini_vision_model": _env("GEMINI_VISION_MODEL", "gemini-3.5-flash-lite"),
        "grok_vision_model": _env("GROK_VISION_MODEL", "grok-2-vision-1212"),
        "gemini_embedding_model": _env("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"),
        "openclip_model": f"{_env('OPENCLIP_MODEL', 'ViT-B-32')}/{_env('OPENCLIP_PRETRAINED', 'laion2b_s34b_b79k')}",
        "dinov2_model": ai.DINOV2_MODEL,
        "gemini_api_key_set": bool(_env("GEMINI_API_KEY")),
        "xai_api_key_set": bool(_env("XAI_API_KEY")),
        "parent_models_cached": parent_cached_count,
        "enriched_models": enriched_models,
        "pgvector": {
            "visual_vectors": pg_visual_count,
            "dinov2_vectors": pg_dinov2_count,
            "metadata_vectors": pg_meta_count,
        },
        "chroma": {
            "visual_vectors": chroma_visual_count,
            "dinov2_vectors": chroma_dinov2_count,
            "metadata_vectors": chroma_meta_count,
        },
        "faiss": {
            "visual_index_ready": faiss_visual_ready,
            "dinov2_index_ready": faiss_dinov2_ready,
            "metadata_index_ready": faiss_meta_ready,
        },
        "index_job": get_index_job_status(),
    }
