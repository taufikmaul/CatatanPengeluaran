"""
app/models/ai_error_log.py — Model log error penggunaan provider AI (Sumopod & OpenRouter).
"""
from datetime import datetime, timezone

from sqlalchemy import DateTime, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.database.connection import Base


def _utc_now() -> datetime:
    """Return naive UTC timestamp agar kompatibel dengan kolom TIMESTAMP tanpa timezone."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class AiErrorLog(Base):
    """Catatan error saat memanggil layanan AI (runtime maupun uji konfigurasi)."""

    __tablename__ = "ai_error_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    provider: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    operation: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    model_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    endpoint_url: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_type: Mapped[str] = mapped_column(String(64), default="runtime_error", nullable=False)
    error_message: Mapped[str] = mapped_column(Text, nullable=False)
    details: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=_utc_now, nullable=False, index=True
    )

    __table_args__ = (
        Index("ix_ai_error_logs_provider_created", "provider", "created_at"),
    )
