"""
app/models/accounting_entry.py — Transaksi Akuntansi Non-Rutin
(Setor Modal, Prive, Pendapatan/Beban Non-Operasional, Selisih Kasir, Deposit/Jaminan, Pajak, Retur Beli)
"""
from datetime import datetime, date
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base

if TYPE_CHECKING:
    from app.models.bank_account import BankAccount


class AccountingEntry(Base):
    __tablename__ = "accounting_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # modal_setor | prive | pendapatan_lain | beban_lain | cash_over_short
    # | security_deposit | deposit_refund | tax_accrual | tax_payment | purchase_return
    entry_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    # "in" (kas masuk) | "out" (kas keluar) | "none" (non-kas/akrual)
    direction: Mapped[str] = mapped_column(
        String(10), default="in", server_default=text("'in'"), nullable=False
    )
    entry_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    transacted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    bank_account_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("bank_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    expense_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("expenses.id", ondelete="SET NULL"), nullable=True, index=True
    )

    amount: Mapped[Decimal] = mapped_column(Numeric(15, 2), nullable=False)
    account_code: Mapped[str | None] = mapped_column(String(20), nullable=True)
    counterparty: Mapped[str | None] = mapped_column(String(160), nullable=True)
    reference_no: Mapped[str | None] = mapped_column(String(120), nullable=True)
    proof_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    proof_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    performed_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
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

    bank_account: Mapped["BankAccount | None"] = relationship(
        "BankAccount", foreign_keys=[bank_account_id], lazy="selectin"
    )

    __table_args__ = (
        Index("ix_accounting_entries_type_date", "entry_type", "entry_date"),
    )
