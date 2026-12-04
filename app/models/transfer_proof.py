"""
app/models/transfer_proof.py — Penyimpanan file bukti transfer (gambar / PDF) di database
agar persisten lintas restart/redeploy container tanpa ketergantungan volume lokal.
"""
from datetime import datetime
from sqlalchemy import DateTime, Integer, LargeBinary, String
from sqlalchemy.orm import Mapped, mapped_column
from app.database.connection import Base


class TransferProof(Base):
    """Menyimpan bukti transfer untuk penggantian talangan maupun transfer antar rekening."""
    __tablename__ = "transfer_proofs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str] = mapped_column(String(100), nullable=False)
    file_size: Mapped[int] = mapped_column(Integer, nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    uploaded_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
