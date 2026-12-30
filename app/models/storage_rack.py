"""
app/models/storage_rack.py — Model Manajemen Rak (Bahan/Kemasan & Display Produk) serta Kartu Stok QR Transaksional.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import (
    Boolean,
    CheckConstraint,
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
    from app.models.fixed_asset import FixedAsset
    from app.models.master_item import MasterItem
    from app.models.staff_auth import StaffAccount
    from app.models.storefront_opname import StorefrontSku


def _utcnow_naive() -> datetime:
    """UTC naive timestamp kompatibel dengan kolom DateTime eksisting."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class StorageRack(Base):
    """Master rak penyimpanan bahan baku/kemasan (`material`) dan rak display etalase produk (`display`)."""

    __tablename__ = "storage_racks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(String(50), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    rack_type: Mapped[str] = mapped_column(
        String(20), nullable=False, default="material", server_default=text("'material'"), index=True
    )
    zone: Mapped[str] = mapped_column(
        String(40), nullable=False, default="gudang", server_default=text("'gudang'"), index=True
    )
    fixed_asset_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("fixed_assets.id", name="fk_storage_racks_fixed_asset_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    qr_token: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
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

    fixed_asset: Mapped["FixedAsset | None"] = relationship(
        "FixedAsset",
        foreign_keys=[fixed_asset_id],
        lazy="selectin",
    )
    items: Mapped[list["StorageRackItem"]] = relationship(
        "StorageRackItem",
        back_populates="rack",
        cascade="all, delete-orphan",
        order_by="StorageRackItem.sort_order.asc(), StorageRackItem.id.asc()",
        lazy="selectin",
    )


class StorageRackItem(Base):
    """Daftar isi per rak berikut saldo lokal rak dan mode sinkronisasi ledger."""

    __tablename__ = "storage_rack_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    rack_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("storage_racks.id", name="fk_storage_rack_items_rack_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    item_kind: Mapped[str] = mapped_column(
        String(20), nullable=False, default="master_item", server_default=text("'master_item'"), index=True
    )
    master_item_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_storage_rack_items_master_item_id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    storefront_sku_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("storefront_skus.id", name="fk_storage_rack_items_storefront_sku_id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    current_qty_base: Mapped[Decimal] = mapped_column(
        Numeric(16, 4), nullable=False, default=Decimal("0"), server_default=text("0")
    )
    min_qty: Mapped[Decimal | None] = mapped_column(Numeric(16, 4), nullable=True)
    max_qty: Mapped[Decimal | None] = mapped_column(Numeric(16, 4), nullable=True)
    tracking_mode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="bom_log", server_default=text("'bom_log'")
    )
    layer_label: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    sort_order: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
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

    rack: Mapped["StorageRack"] = relationship("StorageRack", back_populates="items")
    master_item: Mapped["MasterItem | None"] = relationship("MasterItem", lazy="selectin")
    storefront_sku: Mapped["StorefrontSku | None"] = relationship("StorefrontSku", lazy="selectin")

    __table_args__ = (
        UniqueConstraint("rack_id", "master_item_id", name="uq_storage_rack_items_rack_master"),
        UniqueConstraint("rack_id", "storefront_sku_id", name="uq_storage_rack_items_rack_sku"),
        CheckConstraint(
            "(master_item_id IS NOT NULL AND storefront_sku_id IS NULL) OR "
            "(master_item_id IS NULL AND storefront_sku_id IS NOT NULL)",
            name="ck_storage_rack_items_single_ref",
        ),
    )


class RackStockMovement(Base):
    """Kartu stok transaksional per rak untuk aksi ambil, kembalikan, restock, waste, opname, dan pindah."""

    __tablename__ = "rack_stock_movements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    rack_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("storage_racks.id", name="fk_rack_movements_rack_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    rack_item_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("storage_rack_items.id", name="fk_rack_movements_rack_item_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    item_kind: Mapped[str] = mapped_column(String(20), nullable=False)
    master_item_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_rack_movements_master_item_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    storefront_sku_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("storefront_skus.id", name="fk_rack_movements_storefront_sku_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    action: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    qty_input: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    unit_input: Mapped[str] = mapped_column(String(50), nullable=False)
    qty_base_delta: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    balance_after_base: Mapped[Decimal] = mapped_column(Numeric(16, 4), nullable=False)
    pair_rack_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("storage_racks.id", name="fk_rack_movements_pair_rack_id", ondelete="SET NULL"),
        nullable=True,
    )
    pair_movement_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("rack_stock_movements.id", name="fk_rack_movements_pair_movement_id", ondelete="SET NULL"),
        nullable=True,
    )
    linked_inventory_movement_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("inventory_movements.id", name="fk_rack_movements_inv_movement_id", ondelete="SET NULL"),
        nullable=True,
    )
    linked_storefront_opname_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("storefront_opname_sessions.id", name="fk_rack_movements_sf_opname_id", ondelete="SET NULL"),
        nullable=True,
    )
    staff_account_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("staff_accounts.id", name="fk_rack_movements_staff_account_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    actor: Mapped[str] = mapped_column(
        String(100), nullable=False, default="system", server_default=text("'system'")
    )
    actor_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    auth_source: Mapped[str] = mapped_column(
        String(30), nullable=False, default="dashboard", server_default=text("'dashboard'")
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now(), index=True
    )

    rack: Mapped["StorageRack"] = relationship("StorageRack", foreign_keys=[rack_id], lazy="noload")
    pair_rack: Mapped["StorageRack | None"] = relationship("StorageRack", foreign_keys=[pair_rack_id], lazy="noload")
    master_item: Mapped["MasterItem | None"] = relationship("MasterItem", lazy="selectin")
    storefront_sku: Mapped["StorefrontSku | None"] = relationship("StorefrontSku", lazy="selectin")
    staff_account: Mapped["StaffAccount | None"] = relationship("StaffAccount", lazy="noload")

    __table_args__ = (
        Index("ix_rack_movements_rack_created", "rack_id", "created_at"),
    )
