"""
app/models/loan.py — Fasilitas Pinjaman Modal Usaha / Leasing & Riwayat Cicilan (Pokok + Bunga + Admin)
"""
from datetime import datetime, date
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import Date, DateTime, ForeignKey, Integer, Numeric, String, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base

if TYPE_CHECKING:
    from app.models.bank_account import BankAccount


class LoanFacility(Base):
    __tablename__ = "loan_facilities"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    loan_name: Mapped[str] = mapped_column(String(160), nullable=False)
    lender_name: Mapped[str] = mapped_column(String(160), nullable=False)
    # bank_loan | leasing | other_loan
    loan_type: Mapped[str] = mapped_column(
        String(40), default="bank_loan", server_default=text("'bank_loan'"), nullable=False
    )
    disbursement_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    disbursed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    principal_amount: Mapped[Decimal] = mapped_column(Numeric(15, 2), nullable=False)
    paid_principal: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), default=Decimal("0"), server_default=text("0"), nullable=False
    )
    interest_rate_pct: Mapped[Decimal] = mapped_column(
        Numeric(6, 2), default=Decimal("0"), server_default=text("0"), nullable=False
    )
    tenor_months: Mapped[int] = mapped_column(
        Integer, default=12, server_default=text("12"), nullable=False
    )

    bank_account_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("bank_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    status: Mapped[str] = mapped_column(
        String(30), default="active", server_default=text("'active'"), nullable=False, index=True
    )  # active | paid_off | cancelled
    reference_no: Mapped[str | None] = mapped_column(String(120), nullable=True)
    proof_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    proof_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    disbursed_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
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
    installments: Mapped[list["LoanInstallment"]] = relationship(
        "LoanInstallment",
        back_populates="loan",
        cascade="all, delete-orphan",
        order_by="LoanInstallment.payment_date.asc(), LoanInstallment.id.asc()",
        lazy="selectin",
    )


class LoanInstallment(Base):
    __tablename__ = "loan_installments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    loan_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("loan_facilities.id", ondelete="CASCADE"), nullable=False, index=True
    )
    installment_no: Mapped[int] = mapped_column(
        Integer, default=1, server_default=text("1"), nullable=False
    )
    payment_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    principal_amount: Mapped[Decimal] = mapped_column(Numeric(15, 2), nullable=False)
    interest_amount: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), default=Decimal("0"), server_default=text("0"), nullable=False
    )
    admin_fee: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), default=Decimal("0"), server_default=text("0"), nullable=False
    )

    bank_account_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("bank_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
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

    loan: Mapped["LoanFacility"] = relationship("LoanFacility", back_populates="installments")
    bank_account: Mapped["BankAccount | None"] = relationship(
        "BankAccount", foreign_keys=[bank_account_id], lazy="selectin"
    )
