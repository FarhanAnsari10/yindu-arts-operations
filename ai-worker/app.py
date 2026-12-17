"""Stateless DINOv2 + OpenCLIP embedding worker for Yindu Arts Ygr.

Designed to run in a Private Hugging Face Space (16 GB RAM free, port 7860)
so a lightweight Render Free backend can offload PyTorch inference over HTTPS.
"""
from __future__ import annotations

import io
import json
import os
import secrets
import threading
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError

Image.MAX_IMAGE_PIXELS = 40_000_000

DINOV2_MODEL = os.getenv("DINOV2_MODEL", "facebook/dinov2-small")
OPENCLIP_MODEL = os.getenv("OPENCLIP_MODEL", "ViT-B-32")
OPENCLIP_PRETRAINED = os.getenv("OPENCLIP_PRETRAINED", "laion2b_s34b_b79k")
WORKER_API_KEY = os.getenv("WORKER_API_KEY", "").strip()

_lock = threading.Lock()
_dinov2_bundle = None  # (processor, model, torch)
_openclip_bundle = None  # (model, preprocess, tokenizer, torch)


def _require_worker_key(x_worker_key: str = Header(default="")) -> None:
    if WORKER_API_KEY and not secrets.compare_digest(x_worker_key, WORKER_API_KEY):
        raise HTTPException(status_code=401, detail="Invalid worker key")


def _load_dinov2():
    global _dinov2_bundle
    if _dinov2_bundle is not None:
        return _dinov2_bundle
    with _lock:
        if _dinov2_bundle is None:
            import torch
            from transformers import AutoImageProcessor, AutoModel

            processor = AutoImageProcessor.from_pretrained(DINOV2_MODEL)
            model = AutoModel.from_pretrained(DINOV2_MODEL)
            model.eval()
            _dinov2_bundle = (processor, model, torch)
    return _dinov2_bundle


def _load_openclip():
    global _openclip_bundle
    if _openclip_bundle is not None:
        return _openclip_bundle
    with _lock:
        if _openclip_bundle is None:
            import open_clip
            import torch

            model, _, preprocess = open_clip.create_model_and_transforms(
                OPENCLIP_MODEL, pretrained=OPENCLIP_PRETRAINED
            )
            tokenizer = open_clip.get_tokenizer(OPENCLIP_MODEL)
            model.eval()
            _openclip_bundle = (model, preprocess, tokenizer, torch)
    return _openclip_bundle


def _warmup_all() -> None:
    for loader in (_load_dinov2, _load_openclip):
        try:
            loader()
        except Exception:
            pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if os.getenv("WARMUP_ON_BOOT", "true").lower() not in {"0", "false", "no", "off"}:
        threading.Thread(target=_warmup_all, daemon=True).start()
    yield


app = FastAPI(title="Yindu Arts AI Embedding Worker", version="1.0.0", lifespan=lifespan)


async def _decode_uploads(files: list[UploadFile]) -> list[Image.Image]:
    images: list[Image.Image] = []
    for f in files:
        raw = await f.read()
        if not raw:
            raise HTTPException(status_code=400, detail=f"Empty image: {f.filename or 'file'}")
        try:
            with Image.open(io.BytesIO(raw)) as im:
                im.load()
                images.append(im.convert("RGB"))
        except (UnidentifiedImageError, OSError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"Invalid image: {exc}") from exc
    return images


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "dinov2_model": DINOV2_MODEL,
        "dinov2_loaded": _dinov2_bundle is not None,
        "openclip_model": f"{OPENCLIP_MODEL}/{OPENCLIP_PRETRAINED}",
        "openclip_loaded": _openclip_bundle is not None,
        "worker_key_protected": bool(WORKER_API_KEY),
    }


@app.post("/embed/dinov2", dependencies=[Depends(_require_worker_key)])
async def embed_dinov2(files: list[UploadFile] = File(...)) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=400, detail="At least one image file is required")
    images = await _decode_uploads(files)
    processor, model, torch = _load_dinov2()
    with torch.inference_mode():
        inputs = processor(images=images, return_tensors="pt")
        feats = model(**inputs).last_hidden_state[:, 0, :]
        feats = feats / feats.norm(dim=-1, keepdim=True).clamp(min=1e-12)
    vectors = [[round(float(x), 6) for x in row] for row in feats.cpu().tolist()]
    return {
        "vectors": vectors,
        "dim": len(vectors[0]) if vectors else 0,
        "engine": f"dinov2:{DINOV2_MODEL}",
    }


@app.post("/embed/openclip", dependencies=[Depends(_require_worker_key)])
async def embed_openclip(
    files: list[UploadFile] | None = File(default=None),
    texts_json: str = Form(default="[]"),
) -> dict[str, Any]:
    try:
        texts = json.loads(texts_json or "[]")
        if not isinstance(texts, list):
            raise ValueError("texts_json must be a JSON array")
        texts = [str(t) for t in texts]
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Invalid texts_json: {exc}") from exc

    if not files and not texts:
        raise HTTPException(status_code=400, detail="Provide files or texts_json")

    model, preprocess, tokenizer, torch = _load_openclip()
    image_vectors: list[list[float]] = []
    text_vectors: list[list[float]] = []

    if files:
        images = await _decode_uploads(files)
        batch = torch.stack([preprocess(im) for im in images])
        with torch.inference_mode():
            feats = model.encode_image(batch)
            feats = feats / feats.norm(dim=-1, keepdim=True).clamp(min=1e-12)
        image_vectors = [[round(float(x), 6) for x in row] for row in feats.cpu().tolist()]

    if texts:
        tokens = tokenizer(texts)
        with torch.inference_mode():
            feats = model.encode_text(tokens)
            feats = feats / feats.norm(dim=-1, keepdim=True).clamp(min=1e-12)
        text_vectors = [[round(float(x), 6) for x in row] for row in feats.cpu().tolist()]

    dim = len(image_vectors[0]) if image_vectors else (len(text_vectors[0]) if text_vectors else 512)
    return {
        "image_vectors": image_vectors,
        "text_vectors": text_vectors,
        "dim": dim,
        "engine": f"openclip:{OPENCLIP_MODEL}/{OPENCLIP_PRETRAINED}",
    }
