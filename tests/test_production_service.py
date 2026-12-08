"""
tests/test_production_service.py - Unit & integration tests untuk modul Catatan Produksi.
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.models.expense import Expense
from app.models.expense_log import ExpenseLog
from app.models.incoming_transaction import IncomingTransaction, IncomingTransactionItem
from app.models.master_item import MasterItem
from app.models.menu_product import MenuIngredient, MenuProduct
from app.models.production import BaseCakeStockLedger, CustomCakeBaseMapping, ProductionEntry
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token
from app.services.production_catalog_service import (
    list_custom_mappings,
    sync_production_catalog,
    upsert_custom_mapping,
)
from app.services.production_service import (
    adjust_base_cake_stock,
    create_production_batch,
    delete_production_entry,
    export_production_dashboard_csv,
    get_base_cake_stock_status,
    get_production_dashboard,
    update_production_entry,
)


@pytest.mark.asyncio
async def test_sync_production_catalog_idempotent(db):
    first = await sync_production_catalog(db)
    await db.commit()
    assert first["created_menus"] > 80
    assert first["linked_base_ingredients"] >= 40
    assert first["created_custom_mappings"] > 50

    second = await sync_production_catalog(db)
    assert second["created_menus"] == 0
    assert second["linked_base_ingredients"] == 0
    assert second["created_custom_mappings"] == 0

    bogel = (
        await db.execute(select(MenuProduct).where(MenuProduct.name == "Bogel Cake - Belgian Choco"))
    ).scalar_one()
    assert bogel.item_type == "finished"
    assert len(bogel.ingredients) == 1
    assert bogel.ingredients[0].sub_menu_id is not None


@pytest.mark.asyncio
async def test_auto_deduct_cake_stock_reject_and_deficit_handling(db):
    await sync_production_catalog(db)
    await db.commit()

    base_coklat_7 = (
        await db.execute(select(MenuProduct).where(MenuProduct.name == "Cake Stock Coklat - Bogel (7 cm)"))
    ).scalar_one()
    bogel_belgian = (
        await db.execute(select(MenuProduct).where(MenuProduct.name == "Bogel Cake - Belgian Choco"))
    ).scalar_one()
    base_coklat_16 = (
        await db.execute(select(MenuProduct).where(MenuProduct.name == "Cake Stock Coklat - 16 cm"))
    ).scalar_one()

    # 1. Baking base cake: 10 good, 2 reject -> saldo +10
    await create_production_batch(
        db,
        {
            "production_date": date(2026, 12, 1),
            "source_channel": "web_quick",
            "entries": [
                {
                    "stream_type": "cake_stock",
                    "menu_product_id": base_coklat_7.id,
                    "qty_good": 10,
                    "qty_reject": 2,
                    "reject_reason": "Bantat",
                }
            ],
        },
        actor="test:baker",
    )
    await db.commit()

    stock = await get_base_cake_stock_status(db)
    by_id = {item["base_menu_product_id"]: item for item in stock["items"]}
    assert by_id[base_coklat_7.id]["current_stock"] == 10.0

    # 2. Produksi Bogel Cake: 8 good + 1 reject -> konsumsi 9 pcs -> sisa 1 (ok)
    # dan Custom Belgian Choco 16 cm: 3 pcs (belum ada stok 16 cm) -> defisit -3 tanpa hard block
    res2 = await create_production_batch(
        db,
        {
            "production_date": date(2026, 12, 1),
            "source_channel": "telegram_text",
            "entries": [
                {
                    "stream_type": "cake_ready",
                    "menu_product_id": bogel_belgian.id,
                    "qty_good": 8,
                    "qty_reject": 1,
                    "reject_reason": "Rusak Dekor",
                },
                {
                    "stream_type": "custom",
                    "flavor": "Belgian Choco",
                    "size_label": "16cm",
                    "qty_good": 3,
                    "qty_reject": 0,
                },
            ],
        },
        actor="telegram:111",
    )
    await db.commit()

    assert len(res2["deficit_items"]) == 1
    assert res2["deficit_items"][0]["base_menu_product_id"] == base_coklat_16.id
    assert res2["deficit_items"][0]["projected_balance"] == -3.0

    stock2 = await get_base_cake_stock_status(db)
    by_id2 = {item["base_menu_product_id"]: item for item in stock2["items"]}
    assert by_id2[base_coklat_7.id]["current_stock"] == 1.0
    assert by_id2[base_coklat_16.id]["current_stock"] == -3.0
    assert by_id2[base_coklat_16.id]["status"] == "deficit"


@pytest.mark.asyncio
async def test_multi_layer_edit_and_delete_reversal_audit(db):
    await sync_production_catalog(db)
    await db.commit()

    base_rv_14 = (
        await db.execute(select(MenuProduct).where(MenuProduct.name == "Cake Stock Red Velvet - 14 cm"))
    ).scalar_one()

    # Custom Red Velvet 14 cm memakai 2 loyang per cake
    mappings = await list_custom_mappings(db)
    target_map = next(m for m in mappings if m["custom_flavor"] == "Red Velvet" and m["size_label"] == "14 cm")
    await upsert_custom_mapping(
        db,
        mapping_id=target_map["id"],
        custom_flavor="Red Velvet",
        size_label="14 cm",
        base_menu_product_id=base_rv_14.id,
        qty_per_unit=2.0,
    )
    await adjust_base_cake_stock(
        db,
        base_menu_product_id=base_rv_14.id,
        ledger_type="opening_balance",
        target_physical_qty=10.0,
        notes="Saldo awal chiller",
        actor="dashboard:admin",
    )
    await db.commit()

    created = await create_production_batch(
        db,
        {
            "production_date": date(2026, 12, 2),
            "entries": [
                {
                    "stream_type": "custom",
                    "flavor": "Red Velvet",
                    "size_label": "14 cm",
                    "qty_good": 3,
                    "qty_reject": 0,
                }
            ],
        },
        actor="dashboard:admin",
    )
    await db.commit()
    entry_id = created["batch"]["entries"][0]["id"]

    # 10 - (3 * 2) = 4
    stock_after_create = await get_base_cake_stock_status(db)
    rv_row = next(r for r in stock_after_create["items"] if r["base_menu_product_id"] == base_rv_14.id)
    assert rv_row["current_stock"] == 4.0

    # Edit menjadi qty_good=2 -> 10 - (2 * 2) = 6
    await update_production_entry(db, entry_id, {"qty_good": 2}, actor="dashboard:admin")
    await db.commit()

    stock_after_update = await get_base_cake_stock_status(db)
    rv_row2 = next(r for r in stock_after_update["items"] if r["base_menu_product_id"] == base_rv_14.id)
    assert rv_row2["current_stock"] == 6.0

    # Delete entry -> saldo kembali ke 10 + log tercatat
    deleted = await delete_production_entry(db, entry_id, actor="dashboard:admin")
    assert deleted is True
    await db.commit()

    stock_after_delete = await get_base_cake_stock_status(db)
    rv_row3 = next(r for r in stock_after_delete["items"] if r["base_menu_product_id"] == base_rv_14.id)
    assert rv_row3["current_stock"] == 10.0

    logs = (await db.execute(select(ExpenseLog).where(ExpenseLog.entity_type == "production_entry"))).scalars().all()
    actions = {l.action for l in logs}
    assert {"PRODUCTION_UPDATE", "PRODUCTION_DELETE"} <= actions


@pytest.mark.asyncio
async def test_dashboard_pos_comparison_and_theoretical_materials_no_double_count(db):
    await sync_production_catalog(db)
    await db.commit()

    terigu = MasterItem(item_name="Terigu Segitiga", category="Bahan Kue", satuan_beli="Sak", satuan_resep="Gram", konversi_resep=25000.0)
    cream = MasterItem(item_name="Whipped Cream", category="Bahan Kue", satuan_beli="Pcs", satuan_resep="Gram", konversi_resep=1000.0)
    db.add_all([terigu, cream])
    await db.flush()

    base_coklat_7 = (
        await db.execute(select(MenuProduct).where(MenuProduct.name == "Cake Stock Coklat - Bogel (7 cm)"))
    ).scalar_one()
    bogel_belgian = (
        await db.execute(select(MenuProduct).where(MenuProduct.name == "Bogel Cake - Belgian Choco"))
    ).scalar_one()

    # Cake Stock memakai 100g terigu per base cake
    db.add(MenuIngredient(menu_id=base_coklat_7.id, master_item_id=terigu.id, ingredient_name="Terigu Segitiga", qty=100.0, unit="Gram", yield_factor=1.0))
    # Bogel Cake memakai sub_menu base_coklat_7 + 50g cream
    db.add(MenuIngredient(menu_id=bogel_belgian.id, master_item_id=cream.id, ingredient_name="Whipped Cream", qty=50.0, unit="Gram", yield_factor=1.0))

    # Catat pembelian 1 sak terigu (25.000g)
    db.add(
        Expense(
            expense_date=date(2026, 12, 3),
            item_name="Terigu Segitiga",
            qty=Decimal("1"),
            unit="Sak",
            category="Bahan Kue",
            unit_price=Decimal("250000"),
            total_price=Decimal("250000"),
            master_item_id=terigu.id,
        )
    )

    # Catat POS sale Bogel Cake - Belgian Choco: 6 pcs
    tx = IncomingTransaction(
        source_type="pos",
        receipt_no="POS-1001",
        transaction_date=date(2026, 12, 3),
        order_type="Dine In",
        payment_method="Tunai",
        gross_sales=300000.0,
        net_sales=300000.0,
        net_received=300000.0,
        status="paid",
    )
    db.add(tx)
    await db.flush()
    db.add(
        IncomingTransactionItem(
            transaction_id=tx.id,
            product_name="Bogel Cake - Belgian Choco",
            qty=6.0,
            unit_price=50000.0,
            gross_amount=300000.0,
        )
    )
    await db.commit()

    # Produksi: 10 Cake Stock + 8 Bogel Cake (good=7, reject=1)
    await create_production_batch(
        db,
        {
            "production_date": date(2026, 12, 3),
            "entries": [
                {"stream_type": "cake_stock", "menu_product_id": base_coklat_7.id, "qty_good": 10, "qty_reject": 0},
                {"stream_type": "cake_ready", "menu_product_id": bogel_belgian.id, "qty_good": 7, "qty_reject": 1, "reject_reason": "Gosong"},
            ],
        },
        actor="dashboard:admin",
    )
    await db.commit()

    dash = await get_production_dashboard(db, start_date=date(2026, 12, 1), end_date=date(2026, 12, 31), include_financials=True)
    assert dash["summary"]["total_good"] == 17.0
    assert dash["summary"]["total_reject"] == 1.0

    # POS comparison: produksi good=7 vs terjual=6 -> variance=+1
    comp = next(c for c in dash["pos_comparison"] if c["product_name"] == "Bogel Cake - Belgian Choco")
    assert comp["qty_produced_good"] == 7.0
    assert comp["qty_sold_pos"] == 6.0
    assert comp["variance_qty"] == 1.0

    # Theoretical materials: terigu = 10 * 100 = 1000g (bukan double count!), cream = (7+1) * 50 = 400g
    mat_map = {m["master_item_id"]: m for m in dash["theoretical_materials"]}
    assert mat_map[terigu.id]["theoretical_qty"] == 1000.0
    assert mat_map[terigu.id]["actual_purchased_qty"] == 25000.0
    assert mat_map[cream.id]["theoretical_qty"] == 400.0

    csv_out = export_production_dashboard_csv(dash)
    assert "Bogel Cake - Belgian Choco" in csv_out


@pytest.mark.asyncio
async def test_api_rbac_smart_paste_and_staff_date_restriction(client, db):
    await sync_production_catalog(db)
    await db.commit()

    staff_cookies = {SESSION_COOKIE_NAME: create_session_token("staff")}
    purchasing_cookies = {SESSION_COOKIE_NAME: create_session_token("purchasing")}
    admin_cookies = {SESSION_COOKIE_NAME: create_session_token("admin")}

    # Purchasing tidak bisa membuat batch produksi
    resp_forbidden = await client.post(
        "/api/v1/production/batches",
        json={
            "production_date": date.today().isoformat(),
            "entries": [{"stream_type": "custom", "flavor": "Belgian Choco", "size_label": "14 cm", "qty_good": 2}],
        },
        cookies=purchasing_cookies,
    )
    assert resp_forbidden.status_code == 403

    # Smart Paste endpoint parse-text
    resp_parse = await client.post(
        "/api/v1/production/parse-text",
        json={"text": "Cake stock coklat 12 pendek 20, bogel belgian 10, custom strawberry cheese 2"},
        cookies=staff_cookies,
    )
    assert resp_parse.status_code == 200
    pdata = resp_parse.json()
    assert len(pdata["data"]["items"]) == 3
    assert len(pdata["data"]["needs_size_indices"]) == 1  # custom tanpa ukuran

    # Staff membuat entry tanggal kemarin -> tidak boleh diedit/dihapus oleh staff
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    resp_old = await client.post(
        "/api/v1/production/batches",
        json={
            "production_date": yesterday,
            "entries": [{"stream_type": "custom", "flavor": "Belgian Choco", "size_label": "14 cm", "qty_good": 2}],
        },
        cookies=admin_cookies,
    )
    assert resp_old.status_code == 201
    old_entry_id = resp_old.json()["batch"]["entries"][0]["id"]

    resp_edit_old = await client.put(
        f"/api/v1/production/entries/{old_entry_id}",
        json={"qty_good": 5},
        cookies=staff_cookies,
    )
    assert resp_edit_old.status_code == 403

    # Staff dashboard menyembunyikan angka finansial HPP
    resp_dash_staff = await client.get("/api/v1/production/dashboard", cookies=staff_cookies)
    assert resp_dash_staff.status_code == 200
    assert resp_dash_staff.json()["include_financials"] is False
    assert resp_dash_staff.json()["summary"]["estimated_reject_hpp_loss"] is None
