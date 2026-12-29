"""
app/utils/image_optimizer.py — Optimasi ukuran & orientasi gambar struk
sebelum dikirim ke AI Vision (Sumopod) agar lebih cepat, hemat bandwidth,
dan tetap terbaca tajam (termasuk foto/dokumen resolusi tinggi).
"""
from __future__ import annotations

import base64
import io
import logging
import time
from typing import Tuple

logger = logging.getLogger(__name__)

_DEFAULT_MAX_DIM = 1600
_DEFAULT_JPEG_QUALITY = 82
_SKIP_COMPRESS_MAX_BYTES = 220 * 1024  # 220 KB


def _needs_exif_transpose(img) -> bool:
    """True bila metadata EXIF Orientation bukan normal (1)."""
    try:
        exif = img.getexif()
        orientation = exif.get(274, 1) if exif else 1
        return orientation not in (None, 1)
    except Exception:
        return False


def optimize_image_base64_sync(
    base64_image: str,
    *,
    max_dim: int = _DEFAULT_MAX_DIM,
    quality: int = _DEFAULT_JPEG_QUALITY,
) -> Tuple[str, str]:
    """
    Optimasi gambar base64 (auto-rotate EXIF, resize maks `max_dim`, kompres JPEG).
    Return: (base64_string, mime_type) — bila gambar gagal di-decode atau bukan
    format yang didukung Pillow, kembalikan input asli apa adanya.
    """
    if not base64_image:
        return base64_image, "image/jpeg"

    t0 = time.perf_counter()
    try:
        raw_bytes = base64.b64decode(base64_image, validate=False)
    except Exception:
        return base64_image, "image/jpeg"

    orig_len = len(raw_bytes)
    if orig_len == 0:
        return base64_image, "image/jpeg"

    try:
        from PIL import Image, ImageOps
    except ImportError:
        return base64_image, "image/jpeg"

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            orig_size = img.size
            orig_fmt = (img.format or "").upper()
            needs_rotate = _needs_exif_transpose(img)
            needs_resize = max(orig_size) > max_dim
            is_jpeg = orig_fmt == "JPEG"

            # Lewati re-encode bila sudah JPEG kecil, dimensi aman, & tidak perlu rotasi EXIF
            if is_jpeg and orig_len <= _SKIP_COMPRESS_MAX_BYTES and not needs_resize and not needs_rotate:
                return base64_image, "image/jpeg"

            if needs_rotate:
                img = ImageOps.exif_transpose(img)

            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            elif img.mode != "RGB":
                img = img.convert("RGB")

            if max(img.size) > max_dim:
                img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)

            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=quality, optimize=True)
            out_bytes = buf.getvalue()

            # Jika tidak ada rotasi/resize dan hasil kompres malah lebih besar, pakai yang asli
            if (
                not needs_rotate
                and not needs_resize
                and is_jpeg
                and len(out_bytes) >= orig_len
            ):
                return base64_image, "image/jpeg"

            elapsed_ms = round((time.perf_counter() - t0) * 1000)
            logger.info(
                "image_optimized orig_kb=%.1f opt_kb=%.1f orig=%sx%s opt=%sx%s rotated=%s ms=%s",
                orig_len / 1024.0,
                len(out_bytes) / 1024.0,
                orig_size[0],
                orig_size[1],
                img.size[0],
                img.size[1],
                needs_rotate,
                elapsed_ms,
            )
            return base64.b64encode(out_bytes).decode("utf-8"), "image/jpeg"
    except Exception as exc:
        logger.debug("image_optimized skipped (%s)", exc)
        return base64_image, "image/jpeg"
