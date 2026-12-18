"""AI embedding service.

Primary engine: DINOv2 (facebook/dinov2-small, 384-dim) via HuggingFace Transformers
or an offloaded Private Hugging Face Space worker (AI_WORKER_URL).
Fallback chain: DINOv2 -> OpenCLIP (if open_clip is installed & AI_ENGINE=openclip) ->
deterministic Pillow perceptual embedding (always available, clearly labelled).
No paid APIs, no custom training. Embeddings are L2-normalized; cosine = dot product.
"""
import importlib.util
import io
import json
import os
import threading

AI_ENGINE = os.getenv("AI_ENGINE", "dinov2").lower()  # dinov2 | openclip
DINOV2_MODEL = os.getenv("DINOV2_MODEL", "facebook/dinov2-small")
OPENCLIP_MODEL = os.getenv("OPENCLIP_MODEL", "ViT-B-32")
OPENCLIP_PRETRAINED = os.getenv("OPENCLIP_PRETRAINED", "laion2b_s34b_b79k")

_lock = threading.Lock()
_dinov2_bundle = None  # (processor, model, torch)
_openclip = None  # (model, preprocess, torch)
_http_session = None


def _worker_url() -> str:
    return os.getenv("AI_WORKER_URL", "").strip().rstrip("/")


def is_remote_worker_enabled() -> bool:
    return bool(_worker_url())


def has_local_vision() -> bool:
    return _dinov2_bundle is not None or importlib.util.find_spec("torch") is not None


def server_vision_available() -> bool:
    return is_remote_worker_enabled() or has_local_vision()


def _worker_headers() -> dict[str, str]:
    headers: dict[str, str] = {}
    hf_token = (os.getenv("HF_TOKEN") or os.getenv("AI_WORKER_HF_TOKEN") or "").strip()
    if hf_token:
        headers["Authorization"] = f"Bearer {hf_token}"
    worker_key = os.getenv("AI_WORKER_API_KEY", "").strip()
    if worker_key:
        headers["X-Worker-Key"] = worker_key
    return headers


def _get_http_session():
    global _http_session
    if _http_session is None:
        import requests

        _http_session = requests.Session()
    return _http_session


def _encode_image_jpeg_bytes(image, max_side: int = 768) -> bytes:
    rgb = image.convert("RGB")
    if max(rgb.size) > max_side:
        rgb = rgb.copy()
        rgb.thumbnail((max_side, max_side))
    buf = io.BytesIO()
    rgb.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def remote_embed_dinov2_batch(images) -> list[list[float]]:
    url = _worker_url()
    if not url:
        raise RuntimeError("AI_WORKER_URL is not configured")
    timeout = float(os.getenv("AI_WORKER_TIMEOUT", "60"))
    session = _get_http_session()
    vectors: list[list[float]] = []
    for start in range(0, len(images), 16):
        chunk = images[start : start + 16]
        files = [
            ("files", (f"img_{idx}.jpg", _encode_image_jpeg_bytes(im), "image/jpeg"))
            for idx, im in enumerate(chunk)
        ]
        resp = session.post(f"{url}/embed/dinov2", files=files, headers=_worker_headers(), timeout=timeout)
        resp.raise_for_status()
        payload = resp.json()
        vectors.extend([[float(x) for x in row] for row in (payload.get("vectors") or [])])
    return vectors


def remote_embed_openclip(images=None, texts: list[str] | None = None) -> tuple[list[list[float]], list[list[float]]]:
    url = _worker_url()
    if not url:
        raise RuntimeError("AI_WORKER_URL is not configured")
    timeout = float(os.getenv("AI_WORKER_TIMEOUT", "60"))
    session = _get_http_session()
    imgs = list(images or [])
    txt_list = list(texts or [])
    image_vectors: list[list[float]] = []
    text_vectors: list[list[float]] = []

    if imgs:
        for start in range(0, len(imgs), 16):
            chunk = imgs[start : start + 16]
            files = [
                ("files", (f"img_{idx}.jpg", _encode_image_jpeg_bytes(im), "image/jpeg"))
                for idx, im in enumerate(chunk)
            ]
            data = {"texts_json": json.dumps(txt_list if start == 0 else [])}
            resp = session.post(
                f"{url}/embed/openclip",
                files=files,
                data=data,
                headers=_worker_headers(),
                timeout=timeout,
            )
            resp.raise_for_status()
            payload = resp.json()
            image_vectors.extend([[float(x) for x in row] for row in (payload.get("image_vectors") or [])])
            if start == 0 and txt_list:
                text_vectors = [[float(x) for x in row] for row in (payload.get("text_vectors") or [])]
    elif txt_list:
        resp = session.post(
            f"{url}/embed/openclip",
            data={"texts_json": json.dumps(txt_list)},
            headers=_worker_headers(),
            timeout=timeout,
        )
        resp.raise_for_status()
        payload = resp.json()
        text_vectors = [[float(x) for x in row] for row in (payload.get("text_vectors") or [])]

    return image_vectors, text_vectors


def _norm(vec):
    n = sum(v * v for v in vec) ** 0.5 or 1.0
    return [round(v / n, 6) for v in vec]


def _blend_norm(vecs, weights):
    if not vecs:
        return []
    dim = len(vecs[0])
    acc = [0.0] * dim
    for vec, w in zip(vecs, weights):
        if len(vec) != dim:
            continue
        for i, v in enumerate(vec):
            acc[i] += v * w
    return _norm(acc)


def crop_normalized(image, crop_box=None):
    """Crop PIL image using normalized (x, y, w, h) in [0, 1], if valid."""
    if not crop_box or len(crop_box) != 4:
        return image
    x, y, w, h = [float(v) for v in crop_box]
    if w <= 0.02 or h <= 0.02:
        return image
    iw, ih = image.size
    left = max(0, min(iw - 2, int(round(x * iw))))
    top = max(0, min(ih - 2, int(round(y * ih))))
    right = max(left + 2, min(iw, int(round((x + w) * iw))))
    bottom = max(top + 2, min(ih, int(round((y + h) * ih))))
    return image.crop((left, top, right, bottom))


def trim_uniform_border(image, threshold: int = 18, min_shrink: float = 0.10):
    """Trim uniform screenshot/backdrop borders if they surround a centered design."""
    import numpy as np

    rgb = image.convert("RGB")
    iw, ih = rgb.size
    if iw < 48 or ih < 48:
        return None
    small = rgb.resize((min(256, iw), min(256, ih)))
    arr = np.asarray(small, dtype=np.int16)
    sw, sh = small.size[0], small.size[1]
    edges = np.concatenate([arr[0], arr[-1], arr[:, 0], arr[:, -1]], axis=0)
    bg = np.median(edges, axis=0)
    diff = np.max(np.abs(arr - bg), axis=2)
    ys, xs = np.where(diff > threshold)
    if len(xs) < 16 or len(ys) < 16:
        return None
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    bw = (x1 - x0) / sw
    bh = (y1 - y0) / sh
    if bw < 0.25 or bh < 0.25:
        return None
    if bw > (1.0 - min_shrink) and bh > (1.0 - min_shrink):
        return None
    pad_x = max(2, int(round((x1 - x0) * 0.04)))
    pad_y = max(2, int(round((y1 - y0) * 0.04)))
    left = max(0, int(round((x0 - pad_x) / sw * iw)))
    top = max(0, int(round((y0 - pad_y) / sh * ih)))
    right = min(iw, int(round((x1 + pad_x) / sw * iw)))
    bottom = min(ih, int(round((y1 + pad_y) / sh * ih)))
    if right - left < 24 or bottom - top < 24:
        return None
    return rgb.crop((left, top, right, bottom))


def center_crop_image(image, ratio=0.72):
    """Extract a centered focus crop to emphasize central motif/embroidery."""
    iw, ih = image.size
    cw, ch = max(16, int(round(iw * ratio))), max(16, int(round(ih * ratio)))
    left = max(0, (iw - cw) // 2)
    top = max(0, (ih - ch) // 2)
    return image.crop((left, top, left + cw, top + ch))


def _to_float_list(out):
    if hasattr(out, "tolist"):
        out = out.tolist()
    while isinstance(out, list) and out and isinstance(out[0], list):
        out = out[0]
    return [float(v) for v in out]


def _load_dinov2():
    global _dinov2_bundle
    if _dinov2_bundle is not None:
        return _dinov2_bundle
    with _lock:
        if _dinov2_bundle is None:
            import torch
            from transformers import AutoImageProcessor, AutoModel

            processor = AutoImageProcessor.from_pretrained(DINOV2_MODEL, local_files_only=False)
            model = AutoModel.from_pretrained(DINOV2_MODEL, local_files_only=False)
            model.eval()
            _dinov2_bundle = (processor, model, torch)
    return _dinov2_bundle


def embed_dinov2_batch(images):
    """Batch-embed list[PIL.Image] via DINOv2 (remote worker or local torch)."""
    if not images:
        return []
    if is_remote_worker_enabled():
        return remote_embed_dinov2_batch(images)
    if not has_local_vision():
        raise RuntimeError("Local DINOv2 dependencies are not installed")
    processor, model, torch = _load_dinov2()
    rgb_imgs = [im.convert("RGB") for im in images]
    with torch.inference_mode():
        inputs = processor(images=rgb_imgs, return_tensors="pt")
        feats = model(**inputs).last_hidden_state[:, 0, :]
        feats = feats / feats.norm(dim=-1, keepdim=True).clamp(min=1e-12)
    return [[round(float(x), 6) for x in row] for row in feats.cpu().tolist()]


def _dinov2_embed(image):
    vecs = embed_dinov2_batch([image])
    return vecs[0], f"dinov2:{DINOV2_MODEL}"


def embed_dinov2_views(image, *, multi_view=True):
    """Return [full_vec, focus/trim_vec, hflip_vec, rot180_vec] in one batched pass."""
    from PIL import ImageOps

    rgb = image.convert("RGB")
    flipped = ImageOps.mirror(rgb)
    if multi_view and min(rgb.size) >= 96:
        trimmed = trim_uniform_border(rgb)
        focus_im = trimmed if trimmed is not None else center_crop_image(rgb, 0.72)
        rot180 = rgb.rotate(180)
        full_vec, focus_vec, flip_vec, rot_vec = embed_dinov2_batch([rgb, focus_im, flipped, rot180])
        return [full_vec, focus_vec, flip_vec, rot_vec]
    full_vec, flip_vec = embed_dinov2_batch([rgb, flipped])
    return [full_vec, flip_vec]


def embed_dinov2(image, *, multi_view=False):
    """Embed PIL image directly via DINOv2 (with optional batched full + center-crop fusion)."""
    rgb = image.convert("RGB")
    try:
        if multi_view and min(rgb.size) >= 96:
            full_vec, center_vec = embed_dinov2_batch([rgb, center_crop_image(rgb, 0.72)])
            return {
                "vector": _blend_norm([full_vec, center_vec], [0.72, 0.28]),
                "engine": f"dinov2:{DINOV2_MODEL}+multiview",
                "dim": len(full_vec),
            }
        full_vec, engine = _dinov2_embed(rgb)
        return {"vector": full_vec, "engine": engine, "dim": len(full_vec)}
    except Exception as exc:
        vec, engine = _pillow_embed(rgb)
        return {"vector": vec, "engine": engine, "dim": len(vec), "fallback_errors": [str(exc)]}


def _openclip_embed(image):
    if is_remote_worker_enabled():
        img_vecs, _ = remote_embed_openclip(images=[image])
        return img_vecs[0], f"openclip:{OPENCLIP_MODEL}/{OPENCLIP_PRETRAINED}"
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
    """Deterministic 384-dim mean-centered RGB + edge-gradient embedding. Fallback only."""
    w, h = 12, 8
    small = image.convert("RGB").resize((w, h))
    px = list(small.getdata())
    n = len(px) or 1
    mr = sum(r for r, _, _ in px) / n
    mg = sum(g for _, g, _ in px) / n
    mb = sum(b for _, _, b in px) / n
    vec = []
    lum = []
    for r, g, b in px:
        vec.extend([(r - mr) / 255.0, (g - mg) / 255.0, (b - mb) / 255.0])
        lum.append((0.299 * r + 0.587 * g + 0.114 * b) / 255.0)
    for y in range(h):
        for x in range(w):
            idx = y * w + x
            gx = lum[idx] - lum[y * w + (x - 1 if x > 0 else 0)]
            gy = lum[idx] - lum[(y - 1 if y > 0 else 0) * w + x]
            vec.append((gx + gy) * 0.5)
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
    remote = is_remote_worker_enabled()
    return {
        "configured_engine": AI_ENGINE,
        "dinov2_model": DINOV2_MODEL,
        "openclip_model": f"{OPENCLIP_MODEL}/{OPENCLIP_PRETRAINED}",
        "dinov2_loaded": _dinov2_bundle is not None or remote,
        "openclip_loaded": _openclip is not None or remote,
        "remote_worker_enabled": remote,
        "server_vision_available": server_vision_available(),
    }
