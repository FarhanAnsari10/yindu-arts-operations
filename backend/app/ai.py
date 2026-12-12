"""AI embedding service.

Primary engine: DINOv2 (facebook/dinov2-small, 384-dim) via HuggingFace Transformers.
Fallback chain: DINOv2 -> OpenCLIP (if open_clip is installed & AI_ENGINE=openclip) ->
deterministic Pillow perceptual embedding (always available, clearly labelled).
No paid APIs, no custom training. Embeddings are L2-normalized; cosine = dot product.
"""
import os
import threading

AI_ENGINE = os.getenv("AI_ENGINE", "dinov2").lower()  # dinov2 | openclip
DINOV2_MODEL = os.getenv("DINOV2_MODEL", "facebook/dinov2-small")
OPENCLIP_MODEL = os.getenv("OPENCLIP_MODEL", "ViT-B-32")
OPENCLIP_PRETRAINED = os.getenv("OPENCLIP_PRETRAINED", "laion2b_s34b_b79k")

_lock = threading.Lock()
_dinov2_pipe = None
_openclip = None  # (model, preprocess)


def _norm(vec):
    n = sum(v * v for v in vec) ** 0.5 or 1.0
    return [round(v / n, 6) for v in vec]


def _to_float_list(out):
    if hasattr(out, "tolist"):
        out = out.tolist()
    while isinstance(out, list) and out and isinstance(out[0], list):
        out = out[0]
    return [float(v) for v in out]


def _dinov2_embed(image):
    global _dinov2_pipe
    with _lock:
        if _dinov2_pipe is None:
            from transformers import pipeline  # lazy: torch/transformers are heavy

            _dinov2_pipe = pipeline("image-feature-extraction", DINOV2_MODEL, device=-1)
    out = _dinov2_pipe(image)
    return _norm(_to_float_list(out)), f"dinov2:{DINOV2_MODEL}"


def _openclip_embed(image):
    global _openclip
    with _lock:
        if _openclip is None:
            import open_clip  # optional dependency
            import torch

            model, _, preprocess = open_clip.create_model_and_transforms(
                OPENCLIP_MODEL, pretrained=OPENCLIP_PRETRAINED
            )
            model.eval()
            _openclip = (model, preprocess, torch)
    model, preprocess, torch = _openclip
    with torch.no_grad():
        feat = model.encode_image(preprocess(image).unsqueeze(0))
    return _norm(feat.cpu().float().numpy()[0].tolist()), f"openclip:{OPENCLIP_MODEL}/{OPENCLIP_PRETRAINED}"


def _pillow_embed(image):
    """Deterministic 384-dim perceptual embedding (16x8 RGB pooled to 384). Fallback only."""
    small = image.convert("RGB").resize((16, 8))
    px = list(small.getdata())
    vec = []
    for r, g, b in px:
        vec.extend([r / 255.0, g / 255.0, b / 255.0])
    vec = (vec + [0.0] * 384)[:384]
    return _norm(vec), "pillow-fallback"


def embed_image(image):
    """image: PIL.Image -> dict(vector, engine, dim)."""
    errors = []
    order = []
    if AI_ENGINE == "openclip":
        order = [_openclip_embed, _dinov2_embed]
    else:
        order = [_dinov2_embed, _openclip_embed] if os.getenv("AI_ALLOW_OPENCLIP_FALLBACK") == "1" else [_dinov2_embed]
    for fn in order:
        try:
            vec, engine = fn(image)
            return {"vector": vec, "engine": engine, "dim": len(vec)}
        except Exception as e:  # model not downloaded yet / torch missing / offline
            errors.append(f"{fn.__name__}: {e}")
    vec, engine = _pillow_embed(image)
    return {"vector": vec, "engine": engine, "dim": len(vec), "fallback_errors": errors}


def cosine(a, b):
    if not a or not b or len(a) != len(b):
        return 0.0
    value = sum(x * y for x, y in zip(a, b))
    return max(-1.0, min(1.0, value))


def engine_info():
    return {
        "configured_engine": AI_ENGINE,
        "dinov2_model": DINOV2_MODEL,
        "openclip_model": f"{OPENCLIP_MODEL}/{OPENCLIP_PRETRAINED}",
        "dinov2_loaded": _dinov2_pipe is not None,
        "openclip_loaded": _openclip is not None,
    }
