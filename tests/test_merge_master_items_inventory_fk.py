"""
tests/test_merge_master_items_inventory_fk.py — Test pengamanan FK inventori
dan mode dry_run pada merge_master_items() (Fase 0).
"""
from datetime import date
from decimal import Decimal
import pytest
from sqlalchemy import select
from app.models.inventory import (
    InventoryLot,
    InventoryMovement,
    MaterialOpnameLine,
    MaterialOpnameSession,
)
from app.models.master_item import MasterItem
from app.services.master_item_service import create_master_item, merge_master_items


@pytest.mark.asyncio
async def test_merge_reassigns_inventory_lots_movements_and_opname_lines(db):
    target = await create_master_item(
        db,
        item_name="Susu Carnation",
        category="Bahan Kue",
        satuan_beli="Box",
        satuan_resep="Gram",
        konversi_resep=2000,
    )
    source = await create_master_item(
        db,
        item_name="SKM Carnation 495g",
        category="Bahan Kue",
        satuan_beli="Kaleng",
        satuan_resep="Gram",
        konversi_resep=495,
    )

    lot = InventoryLot(
        master_item_id=source.id,
        lot_code="LOT-001",
        received_date=date(2026, 12, 1),
        base_unit="Gram",
        qty_initial=Decimal("495"),
        qty_remaining=Decimal("495"),
        unit_cost_base=Decimal("30"),
        source_ref_type="purchase",
    )
    db.add(lot)
    await db.flush()

    mov = InventoryMovement(
        master_item_id=source.id,
        movement_date=date(2026, 12, 1),
        movement_type="in",
        qty_base=Decimal("495"),
        base_unit="Gram",
        unit_cost_base=Decimal("30"),
        value_delta=Decimal("14850"),
        lot_id=lot.id,
        ref_type="purchase",
    )
    session = MaterialOpnameSession(opname_date=date(2026, 12, 2), title="Opname #1")
    db.add_all([mov, session])
    await db.flush()

    opname_line = MaterialOpnameLine(
        session_id=session.id,
        master_item_id=source.id,
        item_name_snapshot=source.item_name,
        category_snapshot=source.category,
        base_unit="Gram",
        input_qty=Decimal("495"),
        input_unit="Gram",
        expected_qty=Decimal("495"),
        physical_qty=Decimal("495"),
        variance_qty=Decimal("0"),
    )
    db.add(opname_line)
    await db.flush()

    # Uji dry_run tidak memodifikasi DB
    dry = await merge_master_items(
        db,
        target_item_id=target.id,
        source_item_ids=[source.id],
        dry_run=True,
    )
    assert dry["ok"] is True
    assert dry["dry_run"] is True
    assert dry["impact"]["inventory_lots"] == 1
    assert dry["impact"]["inventory_movements"] == 1
    assert dry["impact"]["material_opname_lines"] == 1
    assert await db.get(MasterItem, source.id) is not None

    # Uji eksekusi merge sesungguhnya
    res = await merge_master_items(
        db,
        target_item_id=target.id,
        source_item_ids=[source.id],
        actor="test_actor",
    )
    assert res["ok"] is True
    assert res["inventory_lots_reassigned"] == 1
    assert res["inventory_movements_reassigned"] == 1
    assert res["material_opname_lines_reassigned"] == 1

    # Source terhapus, tetapi semua data inventori tetap aman di target
    assert await db.get(MasterItem, source.id) is None
    lot_after = await db.scalar(select(InventoryLot).where(InventoryLot.id == lot.id))
    mov_after = await db.scalar(select(InventoryMovement).where(InventoryMovement.id == mov.id))
    op_after = await db.scalar(select(MaterialOpnameLine).where(MaterialOpnameLine.id == opname_line.id))
    assert lot_after is not None and lot_after.master_item_id == target.id
    assert mov_after is not None and mov_after.master_item_id == target.id
    assert op_after is not None and op_after.master_item_id == target.id


@pytest.mark.asyncio
async def test_merge_blocks_opname_session_conflict(db):
    target = await create_master_item(
        db,
        item_name="Tepung Terigu Segitiga Biru",
        category="Bahan Kue",
        satuan_beli="Karung",
        satuan_resep="Gram",
        konversi_resep=25000,
    )
    source = await create_master_item(
        db,
        item_name="Terigu Segitiga 1kg",
        category="Bahan Kue",
        satuan_beli="Kg",
        satuan_resep="Gram",
        konversi_resep=1000,
    )
    session = MaterialOpnameSession(opname_date=date(2026, 12, 7), title="Opname Konflik")
    db.add(session)
    await db.flush()

    db.add_all(
        [
            MaterialOpnameLine(
                session_id=session.id,
                master_item_id=target.id,
                item_name_snapshot=target.item_name,
                category_snapshot=target.category,
                base_unit="Gram",
                input_qty=Decimal("1000"),
                input_unit="Gram",
                expected_qty=Decimal("1000"),
                physical_qty=Decimal("1000"),
                variance_qty=Decimal("0"),
            ),
            MaterialOpnameLine(
                session_id=session.id,
                master_item_id=source.id,
                item_name_snapshot=source.item_name,
                category_snapshot=source.category,
                base_unit="Gram",
                input_qty=Decimal("500"),
                input_unit="Gram",
                expected_qty=Decimal("500"),
                physical_qty=Decimal("500"),
                variance_qty=Decimal("0"),
            ),
        ]
    )
    await db.flush()

    dry = await merge_master_items(
        db,
        target_item_id=target.id,
        source_item_ids=[source.id],
        dry_run=True,
    )
    assert dry["ok"] is False
    assert session.id in dry["opname_conflict_session_ids"]
    assert any(br["type"] == "opname_session_conflict" for br in dry["blocking_reasons"])

    with pytest.raises(ValueError, match="stok opname"):
        await merge_master_items(
            db,
            target_item_id=target.id,
            source_item_ids=[source.id],
        )

    assert await db.get(MasterItem, source.id) is not None
