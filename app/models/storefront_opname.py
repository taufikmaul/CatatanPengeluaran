"""
app/models/storefront_opname.py — Model katalog SKU etalase, sesi opname harian, dan baris hitung fisik.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base


def _utcnow_naive() -> datetime:
    """UTC naive timestamp kompatibel dengan kolom DateTime eksisting tanpa DeprecationWarning."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class StorefrontSku(Base):
    """Master SKU produk jadi etalase untuk opname harian smartphone."""

    __tablename__ = "storefront_skus"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    code: Mapped[str | None] = mapped_column(String(80), nullable=True, unique=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False, unique=True, index=True)
    normalized_key: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    parent_group: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    unit: Mapped[str] = mapped_column(
        String(30), nullable=False, default="pcs", server_default=text("'pcs'")
    )
    menu_product_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("menu_products.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    parent_menu_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("menu_products.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    is_seasonal_variant: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    default_price: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true"), index=True
    )
    sort_order: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=_utcnow_naive,
        onupdate=_utcnow_naive,
        server_default=func.now(),
    )

    menu_product = relationship("MenuProduct", foreign_keys=[menu_product_id], lazy="noload")
    parent_menu = relationship("MenuProduct", foreign_keys=[parent_menu_id], lazy="noload")


class StorefrontOpnameSession(Base):
    """Header sesi opname harian etalase per tanggal."""

    __tablename__ = "storefront_opname_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    opname_date: Mapped[date] = mapped_column(Date, nullable=False, unique=True, index=True)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="draft", server_default=text("'draft'"), index=True
    )  # draft | submitted | locked
    is_historical_backfill: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false"), index=True
    )
    performed_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    locked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    telegram_sent_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=_utcnow_naive,
        onupdate=_utcnow_naive,
        server_default=func.now(),
    )

    lines: Mapped[list["StorefrontOpnameLine"]] = relationship(
        "StorefrontOpnameLine",
        back_populates="session",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="StorefrontOpnameLine.id",
    )


class StorefrontOpnameLine(Base):
    """Baris detail opname harian per SKU: saldo awal, mutasi, sisa teoritis, fisik closing, dan selisih."""

    __tablename__ = "storefront_opname_lines"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("storefront_opname_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    opname_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    sku_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("storefront_skus.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    sku_name_snapshot: Mapped[str] = mapped_column(String(255), nullable=False)
    category_snapshot: Mapped[str] = mapped_column(String(100), nullable=False)
    unit_snapshot: Mapped[str] = mapped_column(
        String(30), nullable=False, default="pcs", server_default=text("'pcs'")
    )
    opening_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    in_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    in_prefill_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    return_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    return_reason: Mapped[str | None] = mapped_column(String(120), nullable=True)
    out_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    out_prefill_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    expected_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    closing_physical_qty: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    variance_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    is_counted: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_anomaly_confirmed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=_utcnow_naive,
        onupdate=_utcnow_naive,
        server_default=func.now(),
    )

    session: Mapped["StorefrontOpnameSession"] = relationship(
        "StorefrontOpnameSession", back_populates="lines"
    )
    sku: Mapped["StorefrontSku"] = relationship("StorefrontSku", lazy="selectin")

    __table_args__ = (
        UniqueConstraint("session_id", "sku_id", name="uq_opname_session_sku"),
        Index("ix_opname_lines_date_sku", "opname_date", "sku_id"),
    )
