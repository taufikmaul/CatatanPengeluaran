"""
app/services/invoice_file_service.py — Validasi, penyimpanan DB, dan praproses gambar invoice Purchasing.
Mendukung upload foto/gambar (dengan OCR Vision AI) dan PDF (disimpan sebagai lampiran tanpa OCR).
"""
from __future__ import annotations

import base64
import io
import os
import re
from PIL import Image, ImageOps
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import validate_upload_file
from app.models.invoice_proof import InvoiceProof

ALLOWED_INVOICE_IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic")
ALLOWED_INVOICE_EXTENSIONS = ALLOWED_INVOICE_IMAGE_EXTENSIONS + (".pdf",)
ALLOWED_INVOICE_MIME_PREFIXES = ("image/", "application/pdf")


def safe_invoice_filename(name: str | None) -> str:
    base = os.path.basename((name or "invoice").strip()) or "invoice"
    cleaned = re.sub(r"[^A-Za-z0-9._\- ]+", "_", base).strip()
    return (cleaned or "invoice")[:200]


def resolve_invoice_content_type(filename: str, content_type: str | None) -> str:
    ct = (content_type or "application/octet-stream").split(";")[0].strip().lower()
    if ct and ct != "application/octet-stream":
        return ct
    low = filename.lower()
    if low.endswith(".pdf"):
        return "application/pdf"
    if low.endswith(".png"):
        return "image/png"
    if low.endswith(".webp"):
        return "image/webp"
    if low.endswith(".gif"):
        return "image/gif"
    if low.endswith(".heic"):
        return "image/heic"
    return "image/jpeg"


def is_pdf_invoice(filename: str | None, content_type: str | None = None) -> bool:
    low_name = (filename or "").strip().lower()
    low_ct = (content_type or "").split(";")[0].strip().lower()
    return low_name.endswith(".pdf") or low_ct == "application/pdf"


def validate_invoice_upload(
    content: bytes,
    filename: str | None,
    content_type: str | None,
) -> tuple[str, str]:
    """Validasi lampiran invoice (gambar atau PDF) dan kembalikan (safe_name, content_type)."""
    validate_upload_file(
        content,
        filename,
        allowed_extensions=ALLOWED_INVOICE_EXTENSIONS,
        content_type=content_type,
        allowed_mime_prefixes=ALLOWED_INVOICE_MIME_PREFIXES,
    )
    safe_name = safe_invoice_filename(filename)
    resolved_ct = resolve_invoice_content_type(safe_name, content_type)
    return safe_name, resolved_ct


def normalize_image_for_ocr(content: bytes, max_dim: int = 2048) -> str:
    """Normalisasi orientasi EXIF, mode warna RGB, dan ukuran gambar ke base64 JPEG untuk OCR."""
    try:
        with Image.open(io.BytesIO(content)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "L"):
                if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                    bg = Image.new("RGB", img.size, (255, 255, 255))
                    rgba = img.convert("RGBA")
                    bg.paste(rgba, mask=rgba.split()[-1])
                    img = bg
                else:
                    img = img.convert("RGB")
            elif img.mode == "L":
                img = img.convert("RGB")

            if max(img.size) > max_dim:
                img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)

            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=88, optimize=True)
            return base64.b64encode(buf.getvalue()).decode("utf-8")
    except Exception:
        return base64.b64encode(content).decode("utf-8")


async def save_invoice_proof(
    db: AsyncSession,
    *,
    content: bytes,
    filename: str,
    content_type: str,
    uploaded_by: str,
) -> InvoiceProof:
    """Simpan file invoice secara persisten ke tabel invoice_proofs."""
    proof = InvoiceProof(
        filename=filename,
        content_type=content_type,
        file_size=len(content),
        data=content,
        uploaded_by=uploaded_by,
    )
    db.add(proof)
    await db.flush()
    return proof


def build_invoice_proof_dict(proof: InvoiceProof) -> dict:
    return {
        "id": proof.id,
        "filename": proof.filename,
        "content_type": proof.content_type,
        "file_size": proof.file_size,
        "url": f"/api/v1/requests/purchasing/invoice-proofs/{proof.id}",
        "is_pdf": is_pdf_invoice(proof.filename, proof.content_type),
        "uploaded_by": proof.uploaded_by,
        "created_at": proof.created_at.isoformat() if proof.created_at else None,
    }
