"""
app/models/prepaid_expense.py — Beban Dibayar Dimuka (Sewa Tahunan, Asuransi, Langganan) & Amortisasi Bulanan
"""
from datetime import datetime, date
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import Date, DateTime, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base

if TYPE_CHECKING:
    from app.models.bank_account import BankAccount


class PrepaidExpense(Base):
    __tablename__ = "prepaid_expenses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    category: Mapped[str] = mapped_column(
        String(100), default="Sewa", server_default=text("'Sewa'"), nullable=False
    )
    vendor_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    payment_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    start_month: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    duration_months: Mapped[int] = mapped_column(Integer, nullable=False)
    total_amount: Mapped[Decimal] = mapped_column(Numeric(15, 2), nullable=False)

    bank_account_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("bank_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    status: Mapped[str] = mapped_column(
        String(30), default="active", server_default=text("'active'"), nullable=False, index=True
    )  # active | completed | cancelled
    reference_no: Mapped[str | None] = mapped_column(String(120), nullable=True)
    proof_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    proof_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    paid_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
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
    amortizations: Mapped[list["PrepaidAmortization"]] = relationship(
        "PrepaidAmortization",
        back_populates="prepaid",
        cascade="all, delete-orphan",
        order_by="PrepaidAmortization.period_year.asc(), PrepaidAmortization.period_month.asc()",
        lazy="selectin",
    )


class PrepaidAmortization(Base):
    __tablename__ = "prepaid_amortizations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    prepaid_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("prepaid_expenses.id", ondelete="CASCADE"), nullable=False, index=True
    )
    period_year: Mapped[int] = mapped_column(Integer, nullable=False)
    period_month: Mapped[int] = mapped_column(Integer, nullable=False)
    amortization_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(15, 2), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100), default="system", server_default=text("'system'"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, server_default=func.now(), nullable=False
    )

    prepaid: Mapped["PrepaidExpense"] = relationship("PrepaidExpense", back_populates="amortizations")

    __table_args__ = (
        UniqueConstraint("prepaid_id", "period_year", "period_month", name="uq_prepaid_amortization_period"),
    )
