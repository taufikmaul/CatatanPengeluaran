"""
app/api/transfer_proofs.py — Upload & retrieval endpoint untuk bukti transfer (gambar / PDF)
"""
from __future__ import annotations

import os
import re
from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_auth, require_roles, validate_upload_file
from app.database.connection import get_db
from app.models.transfer_proof import TransferProof

router = APIRouter(prefix="/transfer-proofs", tags=["transfer-proofs"])

ALLOWED_PROOF_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".pdf")
ALLOWED_PROOF_MIME_PREFIXES = ("image/", "application/pdf")


def _safe_filename(name: str | None) -> str:
    base = os.path.basename((name or "bukti_transfer").strip()) or "bukti_transfer"
    cleaned = re.sub(r"[^A-Za-z0-9._\- ]+", "_", base).strip()
    return (cleaned or "bukti_transfer")[:200]


@router.post("", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_roles("admin", "admin_input", "purchasing"))])
async def upload_transfer_proof(
    request: Request,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    """Unggah file bukti transfer (foto struk/mutasi atau PDF) dan simpan persisten di database."""
    content = await file.read()
    validate_upload_file(
        content,
        file.filename,
        allowed_extensions=ALLOWED_PROOF_EXTENSIONS,
        content_type=file.content_type,
        allowed_mime_prefixes=ALLOWED_PROOF_MIME_PREFIXES,
    )

    safe_name = _safe_filename(file.filename)
    ct = (file.content_type or "application/octet-stream").split(";")[0].strip().lower()
    if ct == "application/octet-stream":
        low = safe_name.lower()
        if low.endswith(".pdf"):
            ct = "application/pdf"
        elif low.endswith(".png"):
            ct = "image/png"
        elif low.endswith(".webp"):
            ct = "image/webp"
        elif low.endswith(".gif"):
            ct = "image/gif"
        else:
            ct = "image/jpeg"

    role = get_current_role(request)
    proof = TransferProof(
        filename=safe_name,
        content_type=ct,
        file_size=len(content),
        data=content,
        uploaded_by=f"dashboard:{role}",
    )
    db.add(proof)
    await db.commit()
    await db.refresh(proof)

    return {
        "ok": True,
        "proof": {
            "id": proof.id,
            "filename": proof.filename,
            "content_type": proof.content_type,
            "file_size": proof.file_size,
            "url": f"/api/v1/transfer-proofs/{proof.id}",
            "uploaded_by": proof.uploaded_by,
            "created_at": proof.created_at.isoformat() if proof.created_at else None,
        },
    }


@router.get("/{proof_id}", dependencies=[Depends(require_auth)])
async def get_transfer_proof(
    proof_id: int,
    db: AsyncSession = Depends(get_db),
):
    """Ambil file bukti transfer untuk pratinjau atau unduhan oleh pengguna terautentikasi."""
    proof = await db.get(TransferProof, proof_id)
    if not proof:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="File bukti transfer tidak ditemukan.",
        )

    safe_name = _safe_filename(proof.filename).replace('"', "")
    return Response(
        content=proof.data,
        media_type=proof.content_type or "application/octet-stream",
        headers={
            "Content-Disposition": f'inline; filename="{safe_name}"',
            "Cache-Control": "private, max-age=3600",
        },
    )
