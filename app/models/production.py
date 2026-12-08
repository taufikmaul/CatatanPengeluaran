"""
app/models/production.py - Model database untuk Catatan Produksi, Ledger Base Cake, dan Mapping Custom.
"""
from datetime import date, datetime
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


class ProductionBatch(Base):
    """Header sesi/batch pencatatan produksi harian per input Telegram, Web, atau Import Excel."""

    __tablename__ = "production_batches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    production_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    source_channel: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default="web_quick",
        server_default=text("'web_quick'"),
        index=True,
    )
    performed_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100),
        nullable=False,
        default="system",
        server_default=text("'system'"),
    )
    msg_link: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_historical_backfill: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
        index=True,
    )
    raw_input_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=datetime.utcnow,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=datetime.utcnow,
        onupdate=datetime.utcnow,
        server_default=func.now(),
    )

    entries: Mapped[list["ProductionEntry"]] = relationship(
        "ProductionEntry",
        back_populates="batch",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="ProductionEntry.id",
    )


class ProductionEntry(Base):
    """Baris detail output produksi (good & reject) per produk, rasa, dan ukuran."""

    __tablename__ = "production_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    batch_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("production_batches.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    production_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    stream_type: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        index=True,
    )  # cake_stock | cake_ready | custom | batch_pastry
    menu_product_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("menu_products.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    product_name_snapshot: Mapped[str] = mapped_column(String(255), nullable=False)
    category_snapshot: Mapped[str | None] = mapped_column(
        String(100), nullable=True, index=True
    )
    flavor: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    size_label: Mapped[str | None] = mapped_column(String(60), nullable=True)
    qty_good: Mapped[Decimal] = mapped_column(
        Numeric(12, 2),
        nullable=False,
        default=Decimal("0"),
        server_default=text("0"),
    )
    qty_reject: Mapped[Decimal] = mapped_column(
        Numeric(12, 2),
        nullable=False,
        default=Decimal("0"),
        server_default=text("0"),
    )
    reject_reason: Mapped[str | None] = mapped_column(String(100), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_stock_deficit: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=datetime.utcnow,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=datetime.utcnow,
        onupdate=datetime.utcnow,
        server_default=func.now(),
    )

    batch: Mapped["ProductionBatch"] = relationship(
        "ProductionBatch", back_populates="entries"
    )
    menu_product = relationship("MenuProduct", lazy="selectin")
    ledger_movements: Mapped[list["BaseCakeStockLedger"]] = relationship(
        "BaseCakeStockLedger",
        back_populates="production_entry",
        cascade="all, delete-orphan",
        lazy="selectin",
    )

    __table_args__ = (
        Index("ix_production_entries_date_stream", "production_date", "stream_type"),
    )


class BaseCakeStockLedger(Base):
    """Ledger mutasi saldo stok Cake Stock (masuk dari baking, terpakai dekor/custom, opname)."""

    __tablename__ = "base_cake_stock_ledger"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    base_menu_product_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("menu_products.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    production_entry_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("production_entries.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    movement_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    ledger_type: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        index=True,
    )  # production_in | consumption | opening_balance | stock_adjustment | reversal
    delta_qty: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor: Mapped[str] = mapped_column(
        String(100),
        nullable=False,
        default="system",
        server_default=text("'system'"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=datetime.utcnow,
        server_default=func.now(),
    )

    base_menu_product = relationship("MenuProduct", lazy="selectin")
    production_entry: Mapped["ProductionEntry | None"] = relationship(
        "ProductionEntry", back_populates="ledger_movements"
    )

    __table_args__ = (
        Index(
            "ix_base_cake_ledger_product_date",
            "base_menu_product_id",
            "movement_date",
        ),
    )


class CustomCakeBaseMapping(Base):
    """Pemetaan (custom_flavor, size_label) ke MenuProduct Cake Stock dan rasio pemakaiannya."""

    __tablename__ = "custom_cake_base_mappings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    custom_flavor: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    size_label: Mapped[str] = mapped_column(String(60), nullable=False, index=True)
    base_menu_product_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("menu_products.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    qty_per_unit: Mapped[Decimal] = mapped_column(
        Numeric(10, 4),
        nullable=False,
        default=Decimal("1.0"),
        server_default=text("1.0"),
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=datetime.utcnow,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=datetime.utcnow,
        onupdate=datetime.utcnow,
        server_default=func.now(),
    )

    base_menu_product = relationship("MenuProduct", lazy="selectin")

    __table_args__ = (
        UniqueConstraint(
            "custom_flavor",
            "size_label",
            name="uq_custom_cake_base_flavor_size",
        ),
    )
