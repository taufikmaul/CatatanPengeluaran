"""
app/models/inventory_opname.py — Pencatatan Stock Opname Nilai Persediaan & Bahan Kedaluwarsa / Waste
"""
from datetime import datetime, date
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base

if TYPE_CHECKING:
    from app.models.master_item import MasterItem


class InventoryOpname(Base):
    __tablename__ = "inventory_opnames"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    opname_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    # stock_opname (nilai fisik stok akhir) | waste_spoilage (bahan basi/rusak)
    adjustment_type: Mapped[str] = mapped_column(
        String(30), default="stock_opname", server_default=text("'stock_opname'"), nullable=False, index=True
    )
    item_name: Mapped[str] = mapped_column(
        String(200), default="Stok Bahan Baku", server_default=text("'Stok Bahan Baku'"), nullable=False
    )
    master_item_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("master_items.id", ondelete="SET NULL"), nullable=True, index=True
    )
    qty: Mapped[Decimal | None] = mapped_column(Numeric(14, 4), nullable=True)
    unit: Mapped[str | None] = mapped_column(String(50), nullable=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(15, 2), nullable=False)
    performed_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    proof_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    proof_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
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

    master_item: Mapped["MasterItem | None"] = relationship(
        "MasterItem", foreign_keys=[master_item_id], lazy="selectin"
    )

    __table_args__ = (
        Index("ix_inventory_opnames_type_date", "adjustment_type", "opname_date"),
    )
