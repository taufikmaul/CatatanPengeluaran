"""
app/models/incoming_payment.py — Riwayat Termin DP, Pelunasan Piutang, dan Refund Penjualan Masuk
"""
from datetime import datetime, date
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import Date, DateTime, ForeignKey, Integer, Numeric, String, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base

if TYPE_CHECKING:
    from app.models.incoming_transaction import IncomingTransaction
    from app.models.bank_account import BankAccount


class IncomingPayment(Base):
    __tablename__ = "incoming_payments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incoming_transaction_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("incoming_transactions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # dp | installment | settlement | refund
    payment_type: Mapped[str] = mapped_column(
        String(30), default="dp", server_default=text("'dp'"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(15, 2), nullable=False)
    payment_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    pay_method: Mapped[str] = mapped_column(
        String(60), default="Transfer", server_default=text("'Transfer'"), nullable=False
    )

    bank_account_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("bank_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    reference_no: Mapped[str | None] = mapped_column(String(120), nullable=True)
    proof_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    proof_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    received_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100), default="system", server_default=text("'system'"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, server_default=func.now(), nullable=False
    )

    incoming_transaction: Mapped["IncomingTransaction"] = relationship(
        "IncomingTransaction", back_populates="payments"
    )
    bank_account: Mapped["BankAccount | None"] = relationship(
        "BankAccount", foreign_keys=[bank_account_id], lazy="selectin"
    )
