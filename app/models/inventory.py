"""
app/models/inventory.py : Model ledger mutasi stok bahan baku, lot kedaluwarsa (FEFO), dan opname per item.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
from typing import TYPE_CHECKING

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

if TYPE_CHECKING:
    from app.models.inventory_opname import InventoryOpname
    from app.models.master_item import MasterItem


def _utcnow_naive() -> datetime:
    """UTC naive timestamp kompatibel dengan kolom DateTime eksisting."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class InventoryLot(Base):
    """Lot stok masuk bahan baku untuk pelacakan kedaluwarsa dan pemakaian FEFO."""

    __tablename__ = "inventory_lots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    master_item_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_inventory_lots_master_item_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    lot_code: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    received_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    expired_date: Mapped[date | None] = mapped_column(Date, nullable=True, index=True)
    base_unit: Mapped[str] = mapped_column(String(50), nullable=False)
    qty_initial: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    qty_remaining: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    unit_cost_base: Mapped[Decimal] = mapped_column(
        Numeric(15, 4), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    source_ref_type: Mapped[str] = mapped_column(String(40), nullable=False)
    source_ref_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true"), index=True
    )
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

    master_item: Mapped["MasterItem"] = relationship("MasterItem", lazy="selectin")


class InventoryMovement(Base):
    """Ledger mutasi saldo bahan baku dalam satuan dasar serta nilai rupiah."""

    __tablename__ = "inventory_movements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    master_item_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_inventory_movements_master_item_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    movement_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    movement_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    qty_base: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    base_unit: Mapped[str] = mapped_column(String(50), nullable=False)
    unit_cost_base: Mapped[Decimal] = mapped_column(
        Numeric(15, 4), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    value_delta: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    lot_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("inventory_lots.id", name="fk_inventory_movements_lot_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    ref_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    ref_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    reversal_of_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("inventory_movements.id", name="fk_inventory_movements_reversal_of_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    reversed_movement_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # Penanda agar reverse_movements_by_ref tidak membalik baris yang sama dua kali.
    is_reversed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false"), index=True
    )
    conversion_warning: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now()
    )

    master_item: Mapped["MasterItem"] = relationship("MasterItem", lazy="selectin")
    lot: Mapped["InventoryLot | None"] = relationship("InventoryLot", lazy="selectin")

    __table_args__ = (
        Index("ix_inv_movements_item_date", "master_item_id", "movement_date"),
        Index("ix_inv_movements_ref", "ref_type", "ref_id"),
    )


class MaterialOpnameSession(Base):
    """Header sesi stock opname fisik bahan baku per item."""

    __tablename__ = "material_opname_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    opname_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    title: Mapped[str] = mapped_column(
        String(160), nullable=False, default="Opname Bahan Baku", server_default=text("'Opname Bahan Baku'")
    )
    category_filter: Mapped[str | None] = mapped_column(String(100), nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="submitted", server_default=text("'submitted'"), index=True
    )
    performed_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    inventory_opname_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("inventory_opnames.id", name="fk_mat_opname_sessions_inv_opname_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    total_expected_value: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    total_physical_value: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    total_variance_value: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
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

    lines: Mapped[list["MaterialOpnameLine"]] = relationship(
        "MaterialOpnameLine",
        back_populates="session",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="MaterialOpnameLine.id",
    )
    inventory_opname: Mapped["InventoryOpname | None"] = relationship(
        "InventoryOpname", foreign_keys=[inventory_opname_id], lazy="noload"
    )


class MaterialOpnameLine(Base):
    """Baris detail opname fisik per MasterItem: saldo teoritis, fisik, dan selisih."""

    __tablename__ = "material_opname_lines"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("material_opname_sessions.id", name="fk_mat_opname_lines_session_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    master_item_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_mat_opname_lines_master_item_id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    item_name_snapshot: Mapped[str] = mapped_column(String(255), nullable=False)
    category_snapshot: Mapped[str] = mapped_column(String(100), nullable=False)
    base_unit: Mapped[str] = mapped_column(String(50), nullable=False)
    input_qty: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    input_unit: Mapped[str] = mapped_column(String(50), nullable=False)
    expected_qty: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    physical_qty: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    variance_qty: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    unit_cost_base: Mapped[Decimal] = mapped_column(
        Numeric(15, 4), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    variance_value: Mapped[Decimal] = mapped_column(
        Numeric(15, 2), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    is_anomaly: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_anomaly_confirmed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    session: Mapped["MaterialOpnameSession"] = relationship(
        "MaterialOpnameSession", back_populates="lines"
    )
    master_item: Mapped["MasterItem"] = relationship("MasterItem", lazy="selectin")

    __table_args__ = (
        UniqueConstraint("session_id", "master_item_id", name="uq_material_opname_session_item"),
    )
