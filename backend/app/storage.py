"""Image storage backend: Cloudinary when configured, local disk fallback otherwise."""
from __future__ import annotations

import hashlib
import io
import os
import re
import urllib.request
import uuid
from pathlib import Path
from typing import Any

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parents[1] / ".env", override=False)
except Exception:
    pass

from PIL import Image, UnidentifiedImageError

# Guard against decompression-bomb images (e.g. crafted 100k x 100k PNGs).
Image.MAX_IMAGE_PIXELS = 40_000_000

_EXT_BY_FORMAT = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "GIF": ".gif"}
_cloudinary_configured = False


def safe_segment(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", value or "").strip("-._")
    return cleaned or "model"


def is_cloudinary_enabled() -> bool:
    if os.getenv("CLOUDINARY_URL", "").strip():
        return True
    return all(
        os.getenv(k, "").strip()
        for k in ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET")
    )


def _ensure_cloudinary():
    global _cloudinary_configured
    import cloudinary
    import cloudinary.uploader
    import cloudinary.utils

    if not _cloudinary_configured:
        if os.getenv("CLOUDINARY_FORCE_IPV4", "1").strip() not in {"0", "false", "no"}:
            try:
                import socket
                import urllib3.util.connection as uc

                uc.allowed_gai_family = lambda: socket.AF_INET
            except Exception:
                pass
        if os.getenv("CLOUDINARY_URL", "").strip():
            cloudinary.config(cloudinary_url=os.getenv("CLOUDINARY_URL", "").strip(), secure=True)
        else:
            cloudinary.config(
                cloud_name=os.getenv("CLOUDINARY_CLOUD_NAME", "").strip(),
                api_key=os.getenv("CLOUDINARY_API_KEY", "").strip(),
                api_secret=os.getenv("CLOUDINARY_API_SECRET", "").strip(),
                secure=True,
            )
        _cloudinary_configured = True
    return cloudinary


def storage_url(path: str) -> str:
    if not path:
        return ""
    if path.startswith("http://") or path.startswith("https://"):
        return path
    return "/storage/" + path.lstrip("/")


def prepare_image_bytes(raw_bytes: bytes) -> tuple[str, bytes, str]:
    """Validate an image and build its high-res 960px JPEG thumbnail + SHA-256 digest."""
    if not raw_bytes:
        raise ValueError("Empty image")
    try:
        with Image.open(io.BytesIO(raw_bytes)) as image:
            image.load()
            image_format = image.format or "JPEG"
            thumb_source = image.convert("RGB")
            thumb_source.thumbnail((960, 960), Image.LANCZOS)
            buf = io.BytesIO()
            thumb_source.save(buf, format="JPEG", quality=92, optimize=True)
            thumb_bytes = buf.getvalue()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError(f"Unsupported or corrupt image: {exc}") from exc

    ext = _EXT_BY_FORMAT.get(image_format, ".jpg")
    digest = hashlib.sha256(raw_bytes).hexdigest()
    return ext, thumb_bytes, digest


def _cloudinary_thumb_url(secure_url: str) -> str:
    marker = "/upload/"
    if marker in secure_url:
        return secure_url.replace(marker, "/upload/w_960,c_limit,f_auto,q_auto:good/", 1)
    return secure_url


def save_photo_assets(
    model_no: str,
    raw_bytes: bytes,
    ext: str,
    thumb_bytes: bytes,
    storage_root: Path,
    model_name: str = "",
) -> tuple[str, str, str]:
    """Store image + thumbnail on Cloudinary (if configured) or local disk.

    Returns (storage_path_or_url, thumb_path_or_url, cloudinary_public_id).
    """
    if is_cloudinary_enabled():
        cloudinary = _ensure_cloudinary()
        folder_prefix = os.getenv("CLOUDINARY_FOLDER", "yindu-arts/models").strip("/")
        seg = safe_segment(model_no)
        folder = f"{folder_prefix}/{seg}"
        context = {"model_no": model_no}
        if model_name:
            context["model_name"] = model_name[:120]
        res = cloudinary.uploader.upload(
            io.BytesIO(raw_bytes),
            folder=folder,
            resource_type="image",
            unique_filename=True,
            overwrite=False,
            tags=[f"model:{seg}", "yindu-arts"],
            context=context,
        )
        secure_url = res["secure_url"]
        public_id = res["public_id"]
        thumb_url = _cloudinary_thumb_url(secure_url)
        return secure_url, thumb_url, public_id

    folder = storage_root / "photos" / safe_segment(model_no)
    folder.mkdir(parents=True, exist_ok=True)
    stem = uuid.uuid4().hex
    filename = f"{stem}{ext}"
    thumb_filename = f"{stem}_thumb.jpg"
    (folder / filename).write_bytes(raw_bytes)
    (folder / thumb_filename).write_bytes(thumb_bytes)

    rel_original = (Path("photos") / safe_segment(model_no) / filename).as_posix()
    rel_thumb = (Path("photos") / safe_segment(model_no) / thumb_filename).as_posix()
    return rel_original, rel_thumb, ""


def open_stored_image(storage_path: str, storage_root: Path) -> Image.Image:
    if storage_path.startswith("http://") or storage_path.startswith("https://"):
        req = urllib.request.Request(storage_path, headers={"User-Agent": "YinduArtsERP/1.0"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read()
        img = Image.open(io.BytesIO(data))
        img.load()
        return img
    root_resolved = storage_root.resolve()
    target = (storage_root / storage_path).resolve()
    if not target.is_relative_to(root_resolved):
        raise ValueError("Invalid storage path")
    img = Image.open(target)
    img.load()
    return img


def delete_photo_assets(
    storage_path: str,
    thumb_path: str,
    public_id: str,
    storage_root: Path,
) -> None:
    if public_id and is_cloudinary_enabled():
        try:
            cloudinary = _ensure_cloudinary()
            cloudinary.uploader.destroy(public_id, resource_type="image")
        except Exception:
            pass
        return

    for rel_path in (storage_path, thumb_path):
        if rel_path and not (rel_path.startswith("http://") or rel_path.startswith("https://")):
            try:
                (storage_root / rel_path).unlink(missing_ok=True)
            except Exception:
                pass


def storage_info(storage_root: Path) -> dict[str, Any]:
    return {
        "mode": "cloudinary" if is_cloudinary_enabled() else "local",
        "cloudinary_folder": os.getenv("CLOUDINARY_FOLDER", "yindu-arts/models") if is_cloudinary_enabled() else "",
    }
