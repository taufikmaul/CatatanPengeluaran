"""
app/models/journal_adjustment.py — Jurnal Penyesuaian Manual Seimbang (Debit == Kredit)
"""
from datetime import datetime, date
from decimal import Decimal

from sqlalchemy import Date, DateTime, ForeignKey, Integer, Numeric, String, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base


class JournalAdjustment(Base):
    __tablename__ = "journal_adjustments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    journal_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    journal_no: Mapped[str] = mapped_column(String(60), unique=True, nullable=False, index=True)
    description: Mapped[str] = mapped_column(String(255), nullable=False)
    status: Mapped[str] = mapped_column(
        String(30), default="posted", server_default=text("'posted'"), nullable=False, index=True
    )  # posted | void
    created_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100), default="system", server_default=text("'system'"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, server_default=func.now(), nullable=False
    )

    lines: Mapped[list["JournalAdjustmentLine"]] = relationship(
        "JournalAdjustmentLine",
        back_populates="journal",
        cascade="all, delete-orphan",
        order_by="JournalAdjustmentLine.id.asc()",
        lazy="selectin",
    )


class JournalAdjustmentLine(Base):
    __tablename__ = "journal_adjustment_lines"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    journal_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("journal_adjustments.id", ondelete="CASCADE"), nullable=False, index=True
    )
    account_code: Mapped[str] = mapped_column(String(20), nullable=False)
    account_name: Mapped[str] = mapped_column(String(120), nullable=False)
    # ASET | KEWAJIBAN | EKUITAS | PENDAPATAN | HPP | OPEX | NON_OP
    account_group: Mapped[str] = mapped_column(String(40), nullable=False)
    bank_account_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("bank_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    debit: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), default=Decimal("0"), server_default=text("0"), nullable=False
    )
    credit: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), default=Decimal("0"), server_default=text("0"), nullable=False
    )
    memo: Mapped[str | None] = mapped_column(String(255), nullable=True)

    journal: Mapped["JournalAdjustment"] = relationship("JournalAdjustment", back_populates="lines")
