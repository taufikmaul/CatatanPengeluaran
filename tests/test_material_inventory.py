"""
tests/test_material_inventory.py : Pengujian terpadu Step 1 sampai Step 6 modul Inventory Bahan.
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting_period_lock import AccountingPeriodLock
from app.models.bank_account import BankAccount
from app.models.incoming_transaction import IncomingTransaction, IncomingTransactionItem
from app.models.inventory import InventoryLot, InventoryMovement
from app.models.invoice_proof import InvoiceProof
from app.models.master_item import MasterItem, MasterItemPackaging
from app.models.menu_product import MenuIngredient, MenuProduct
from app.models.purchase_request import PurchaseRequest, PurchaseRequestItem
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token
from app.services.expense_service import delete_expense, save_expenses, update_expense
from app.services.inventory_service import (
    convert_qty_to_master_base,
    get_item_stock_position,
    send_daily_inventory_telegram_alert,
)
from app.services.invoice_sync_service import confirm_order_with_invoice
from app.services.production_service import (
    create_production_batch,
    delete_production_entry,
    update_production_entry,
)
from app.services.purchase_request_service import (
    approve_purchase_request,
    create_purchase_request,
    receive_warehouse_item,
)


def _assert_neraca_balanced(report: dict, context: str = "") -> None:
    neraca = report["neraca"]
    assets = float(neraca["total_aset"])
    liabilities = float(neraca["subtotal_kewajiban"])
    equity = float(neraca["subtotal_ekuitas"])
    assert abs(assets - (liabilities + equity)) < 1.0, (
        f"Neraca tidak seimbang ({context}): "
        f"Aset={assets}, Kewajiban={liabilities}, Ekuitas={equity}, Diff={assets - (liabilities + equity)}"
    )


def _find_acc_nominal(items: list[dict], code: str) -> float:
    for item in items:
        if item.get("account_code") == code:
            return float(item.get("nominal", 0.0))
    return 0.0


async def _setup_bank_account(db: AsyncSession) -> BankAccount:
    bca = BankAccount(
        name="BCA Utama",
        bank_name="BCA",
        account_type="bank",
        account_code="1-1120",
        opening_balance=Decimal("20000000"),
        is_default=True,
        is_active=True,
        sort_order=1,
    )
    db.add(bca)
    await db.commit()
    await db.refresh(bca)
    return bca


@pytest.mark.asyncio
async def test_step1_bugfix_master_item_config_and_sales_menu_link(
    client, auth_cookies, db: AsyncSession
):
    client.cookies.update(auth_cookies)

    # 1. Buat MasterItem stok vs non-stok kategori jasa
    r1 = await client.post(
        "/api/v1/master-items",
        json={
            "item_name": "Mentega Anchor",
            "category": "Bahan Kue",
            "satuan_beli": "Kg",
            "satuan_ecer": "Kg",
            "satuan_resep": "Gram",
            "konversi_resep": 1000,
            "min_stock": 2000,
        },
    )
    assert r1.status_code == 201, r1.text
    d1 = r1.json()
    assert d1["is_stocked"] is True
    assert d1["min_stock"] == 2000.0

    r_non = await client.post(
        "/api/v1/master-items",
        json={
            "item_name": "Sewa Ruko Bulanan",
            "category": "Sewa",
            "satuan_beli": "Pcs",
            "satuan_ecer": "Pcs",
        },
    )
    assert r_non.status_code == 201, r_non.text
    assert r_non.json()["is_stocked"] is False

    # 2. Bug fix serialize_inventory_opname saat master_item_id terisi
    op_res = await client.post(
        "/api/v1/inventory-adjustments",
        json={
            "opname_date": "2026-10-01",
            "adjustment_type": "stock_opname",
            "item_name": "Opname Mentega",
            "master_item_id": d1["id"],
            "qty": 3,
            "unit": "Kg",
            "amount": 360000,
        },
    )
    assert op_res.status_code == 201, op_res.text
    assert op_res.json()["adjustment"]["master_item_name"] == "Mentega Anchor"

    list_res = await client.get("/api/v1/inventory-adjustments")
    assert list_res.status_code == 200
    assert list_res.json()["adjustments"][0]["master_item_name"] == "Mentega Anchor"

    # 3. Auto-link IncomingTransactionItem.menu_product_id saat import CSV penjualan
    menu = MenuProduct(
        name="Lapis Legit Pandan",
        anonymous_name="MENU-901",
        sku="LLP-01",
        category="Cake",
        unit="Pcs",
        selling_price=150000,
        hpp_manual=50000,
        hpp_mode="manual",
        is_active=True,
    )
    db.add(menu)
    await db.commit()
    await db.refresh(menu)

    csv_content = (
        "No Receipt,Tanggal Penjualan,Tipe Order,Metode Bayar,Nama Produk,SKU Produk,Qty produk,Harga,Penjualan Kotor,Total Diskon,Penjualan Bersih,Status\n"
        "RCP-001,2026-10-05,Take Away,Tunai,Lapis Legit Pandan,LLP-01,2,150000,300000,0,300000,Paid\n"
    ).encode("utf-8")
    imp_res = await client.post(
        "/api/v1/incoming-transactions/import/commit",
        files={"file": ("sales.csv", csv_content, "text/csv")},
        data={"source_type": "pos", "skip_duplicates": "true", "include_void": "true"},
    )
    assert imp_res.status_code == 200, imp_res.text

    tx_item = (await db.execute(select(IncomingTransactionItem))).scalar_one()
    assert tx_item.menu_product_id == menu.id


@pytest.mark.asyncio
async def test_step2_conversions_hybrid_pr_receipt_and_direct_expense_reversals(
    db: AsyncSession,
):
    await _setup_bank_account(db)

    # Item multi-kemasan: Karton = 20000 Gram (10 Pcs @ 2 Kg)
    mi = MasterItem(
        item_name="Cokelat Compound",
        category="Bahan Kue",
        satuan_beli="Karton",
        satuan_ecer="Pcs",
        satuan_resep="Gram",
        konversi_resep=20000,
        is_stocked=True,
    )
    db.add(mi)
    await db.flush()
    pkg = MasterItemPackaging(
        master_item_id=mi.id,
        label="Karton 10x2Kg",
        purchase_unit="Karton",
        retail_qty=10.0,
        retail_unit="Pcs",
        base_qty=20000.0,
        base_unit="Gram",
        is_default=True,
        is_active=True,
    )
    db.add(pkg)
    await db.commit()
    await db.refresh(mi)

    # Cek konversi gagal memberi peringatan jelas (bukan angka salah)
    q_fail, _bu, warn = convert_qty_to_master_base(mi, 2, "Bal")
    assert q_fail is None
    assert warn and "Konfigurasikan kemasan" in warn

    # 1. Alur Hybrid PR: Terima gudang 2 Karton (estimasi Rp 1.000.000/Karton), lalu faktur datang Rp 1.100.000/Karton
    pr = await create_purchase_request(
        db,
        title="PO Cokelat",
        request_date=date(2026, 10, 2),
        status="PENDING",
        items=[
            {
                "item_name": "Cokelat Compound",
                "master_item_id": mi.id,
                "qty": 2,
                "unit": "Karton",
                "category": "Bahan Kue",
                "estimated_price": 1000000,
            }
        ],
    )
    await approve_purchase_request(db, pr.id, reviewer_name="Owner")
    po_item = pr.items[0]
    await receive_warehouse_item(
        db,
        po_item.id,
        qty_received=2,
        expired_date=date(2027, 1, 15),
        received_by="Staf Gudang",
    )

    pos_after_recv = await get_item_stock_position(db, mi.id)
    assert pos_after_recv["qty_base"] == Decimal("40000.0000")
    assert pos_after_recv["value_total"] == Decimal("2000000.00")

    proof = InvoiceProof(
        filename="inv.jpg",
        content_type="image/jpeg",
        file_size=10,
        data=b"0123456789",
    )
    db.add(proof)
    await db.commit()
    await db.refresh(proof)

    await confirm_order_with_invoice(
        db,
        invoice_proof_id=proof.id,
        expense_date=date(2026, 10, 3),
        invoice_number="INV-COK-01",
        supplier_id=None,
        supplier_name="Toko Bahan",
        pay_method="Transfer",
        pay_status="Lunas",
        due_date="-",
        paid_amount=2200000,
        dp_type=None,
        dp_percent=None,
        bank_account_id=None,
        notes="-",
        matched_items=[
            {
                "po_item_id": po_item.id,
                "item_name": "Cokelat Compound",
                "qty": 2,
                "unit": "Karton",
                "unit_price": 1100000,
                "total_price": 2200000,
                "master_item_id": mi.id,
                "packaging_id": pkg.id,
                "base_qty": 40000,
                "base_unit": "Gram",
                "base_unit_price": 55,
            }
        ],
        extra_items=[],
        actor="Purchasing",
    )

    # Qty TIDAK bertambah ganda (tetap 40.000 Gram), tetapi nilai disesuaikan menjadi 2.200.000
    pos_after_inv = await get_item_stock_position(db, mi.id)
    assert pos_after_inv["qty_base"] == Decimal("40000.0000")
    assert pos_after_inv["value_total"] == Decimal("2200000.00")
    assert pos_after_inv["avg_cost_base"] == Decimal("55.0000")

    # 2. Belanja langsung (tanpa PR): beli ecer 3 Pcs (6.000 Gram @ Rp 60/g = Rp 360.000), edit, lalu hapus
    saved = await save_expenses(
        db,
        [
            {
                "expense_date": date(2026, 10, 4),
                "item_name": "Cokelat Compound",
                "qty": 3,
                "unit": "Pcs",
                "category": "Bahan Kue",
                "unit_price": 120000,
                "total_price": 360000,
                "pay_method": "Tunai",
                "pay_status": "Lunas",
                "master_item_id": mi.id,
                "packaging_id": pkg.id,
                "base_qty": 6000,
                "base_unit": "Gram",
                "base_unit_price": 60,
                "review_status": "CONFIRMED",
            }
        ],
        actor="test",
    )
    direct_exp = saved[0]
    pos_after_direct = await get_item_stock_position(db, mi.id)
    assert pos_after_direct["qty_base"] == Decimal("46000.0000")
    assert pos_after_direct["value_total"] == Decimal("2560000.00")

    # Edit qty direct expense dari 3 Pcs menjadi 1 Pcs (2.000 Gram)
    await update_expense(
        db,
        direct_exp.id,
        {"qty": 1, "total_price": 120000, "base_qty": 2000},
        actor="test",
    )
    pos_after_edit = await get_item_stock_position(db, mi.id)
    assert pos_after_edit["qty_base"] == Decimal("42000.0000")
    assert pos_after_edit["value_total"] == Decimal("2320000.00")

    # Delete direct expense membalik mutasi dengan baris 'reversal'
    await delete_expense(db, direct_exp.id, actor="test")
    pos_after_del = await get_item_stock_position(db, mi.id)
    assert pos_after_del["qty_base"] == Decimal("40000.0000")
    assert pos_after_del["value_total"] == Decimal("2200000.00")

    rev_count = len(
        (
            await db.execute(
                select(InventoryMovement).where(InventoryMovement.movement_type == "reversal")
            )
        )
        .scalars()
        .all()
    )
    assert rev_count >= 2


@pytest.mark.asyncio
async def test_step3_production_bom_backflush_cakestock_antidoublecount_and_reject_waste(
    client, auth_cookies, db: AsyncSession
):
    client.cookies.update(auth_cookies)

    tepung = MasterItem(
        item_name="Tepung Terigu Pro",
        category="Bahan Kue",
        satuan_beli="Kg",
        satuan_ecer="Kg",
        satuan_resep="Gram",
        konversi_resep=1000,
        is_stocked=True,
    )
    krim = MasterItem(
        item_name="Whipping Cream",
        category="Bahan Kue",
        satuan_beli="Liter",
        satuan_ecer="Liter",
        satuan_resep="Ml",
        konversi_resep=1000,
        is_stocked=True,
    )
    dus = MasterItem(
        item_name="Dus Kue 20cm",
        category="Packaging",
        satuan_beli="Pcs",
        satuan_ecer="Pcs",
        satuan_resep="Pcs",
        konversi_resep=1,
        is_stocked=True,
    )
    db.add_all([tepung, krim, dus])
    await db.commit()
    for m in (tepung, krim, dus):
        await db.refresh(m)

    # Saldo awal via API: 10.000g Tepung (@ Rp 15/g), 2.000ml Krim (@ Rp 50/ml), 20 Pcs Dus (@ Rp 5000/pcs)
    for mid, q, val in (
        (tepung.id, 10000, 150000),
        (krim.id, 2000, 100000),
        (dus.id, 20, 100000),
    ):
        r = await client.post(
            "/api/v1/inventory/opening-balance",
            json={
                "master_item_id": mid,
                "qty": q,
                "total_value": val,
                "movement_date": "2026-10-01",
            },
        )
        assert r.status_code == 201, r.text

    # Menu 1: Cake Stock Sponge Cokelat 20cm (prepared, 1 batch = 2 cake, butuh 500g Tepung)
    cake_stock = MenuProduct(
        name="Base Cake Cokelat 20cm",
        anonymous_name="PREP-001",
        category="Cake Stock",
        item_type="prepared",
        is_sellable=False,
        batch_yield_qty=2.0,
        unit="Pcs",
    )
    # Menu 2: Ganache Filling (sub-resep non-Cake-Stock, 1 batch = 500 Ml butuh 500 Ml Krim)
    ganache = MenuProduct(
        name="Ganache Filling",
        anonymous_name="PREP-002",
        category="Filling",
        item_type="prepared",
        is_sellable=False,
        batch_yield_qty=500.0,
        batch_yield_unit="Ml",
        unit="Ml",
    )
    # Menu 3: Whole Cake Ready Cokelat 20cm (butuh 1 Base Cake Stock + 250 Ml Ganache + 1 Dus Packaging)
    cake_ready = MenuProduct(
        name="Whole Cake Cokelat 20cm",
        anonymous_name="MENU-001",
        category="Cake Ready",
        item_type="finished",
        is_sellable=True,
        batch_yield_qty=1.0,
        unit="Pcs",
    )
    db.add_all([cake_stock, ganache, cake_ready])
    await db.flush()

    db.add_all([
        MenuIngredient(
            menu_id=cake_stock.id,
            master_item_id=tepung.id,
            ingredient_name="Tepung Terigu Pro",
            qty=500.0,
            unit="Gram",
            yield_factor=1000.0,
            cost_group="ingredient",
        ),
        MenuIngredient(
            menu_id=ganache.id,
            master_item_id=krim.id,
            ingredient_name="Whipping Cream",
            qty=500.0,
            unit="Ml",
            yield_factor=1000.0,
            cost_group="ingredient",
        ),
        MenuIngredient(
            menu_id=cake_ready.id,
            sub_menu_id=cake_stock.id,
            ingredient_name="Base Cake Cokelat 20cm",
            qty=1.0,
            unit="Pcs",
            cost_group="ingredient",
        ),
        MenuIngredient(
            menu_id=cake_ready.id,
            sub_menu_id=ganache.id,
            ingredient_name="Ganache Filling",
            qty=250.0,
            unit="Ml",
            yield_factor=1.0,
            cost_group="ingredient",
        ),
        MenuIngredient(
            menu_id=cake_ready.id,
            master_item_id=dus.id,
            ingredient_name="Dus Kue 20cm",
            qty=1.0,
            unit="Pcs",
            yield_factor=1.0,
            cost_group="packaging",
        ),
    ])
    await db.commit()

    # A. Backfill historis harus diabaikan oleh ledger bahan
    await create_production_batch(
        db,
        {
            "production_date": "2026-10-02",
            "is_historical_backfill": True,
            "entries": [
                {
                    "stream_type": "cake_stock",
                    "menu_product_id": cake_stock.id,
                    "qty_good": 10,
                    "qty_reject": 0,
                }
            ],
        },
        actor="test",
    )
    assert (await get_item_stock_position(db, tepung.id))["qty_base"] == Decimal("10000.0000")

    # B. Baking 4 Cake Stock -> konsumsi 4/2 * 500g = 1.000g Tepung
    res_bake = await create_production_batch(
        db,
        {
            "production_date": "2026-10-05",
            "entries": [
                {
                    "stream_type": "cake_stock",
                    "menu_product_id": cake_stock.id,
                    "qty_good": 4,
                    "qty_reject": 0,
                }
            ],
        },
        actor="dapur",
    )
    assert (await get_item_stock_position(db, tepung.id))["qty_base"] == Decimal("9000.0000")

    # C. Dekor 2 good + 1 reject Whole Cake Ready:
    # - Tepung TIDAK berkurang lagi (anti-double-count Base Cake!)
    # - Krim (via sub-menu Ganache): (2+1) * 250 Ml = 750 Ml (500 good + 250 reject waste)
    # - Dus (packaging): hanya 2 Pcs untuk qty_good
    res_ready = await create_production_batch(
        db,
        {
            "production_date": "2026-10-06",
            "entries": [
                {
                    "stream_type": "cake_ready",
                    "menu_product_id": cake_ready.id,
                    "qty_good": 2,
                    "qty_reject": 1,
                    "reject_reason": "Jatuh",
                }
            ],
        },
        actor="dapur",
    )
    assert (await get_item_stock_position(db, tepung.id))["qty_base"] == Decimal("9000.0000")
    assert (await get_item_stock_position(db, krim.id))["qty_base"] == Decimal("1250.0000")
    assert (await get_item_stock_position(db, dus.id))["qty_base"] == Decimal("18.0000")

    # Cek baris waste untuk reject Krim (250 Ml * Rp 50 = Rp 12.500)
    ready_entry_id = res_ready["batch"]["entries"][0]["id"]
    waste_mvs = (
        await db.execute(
            select(InventoryMovement).where(
                InventoryMovement.ref_type == "production_entry",
                InventoryMovement.ref_id == ready_entry_id,
                InventoryMovement.movement_type == "waste",
                InventoryMovement.is_reversed.is_(False),
            )
        )
    ).scalars().all()
    assert len(waste_mvs) == 1
    assert waste_mvs[0].qty_base == Decimal("-250.0000")
    assert waste_mvs[0].value_delta == Decimal("-12500.00")

    # D. Edit entry produksi (ubah menjadi 10 good agar memicu saldo negatif Krim sebagai material_deficits tanpa gagal)
    upd_res = await update_production_entry(
        db,
        ready_entry_id,
        {"qty_good": 10, "qty_reject": 0},
        actor="dapur",
    )
    assert any(d["master_item_id"] == krim.id and d["projected_balance"] < 0 for d in upd_res["material_deficits"])
    assert (await get_item_stock_position(db, krim.id))["qty_base"] == Decimal("-500.0000")

    # E. Hapus entry produksi -> konsumsi dibalik penuh
    await delete_production_entry(db, ready_entry_id, actor="dapur")
    assert (await get_item_stock_position(db, krim.id))["qty_base"] == Decimal("2000.0000")
    assert (await get_item_stock_position(db, dus.id))["qty_base"] == Decimal("20.0000")

    # F. Cek endpoint HPP Comparison (baking cake_stock tetap tercatat)
    hpp_res = await client.get("/api/v1/inventory/hpp-comparison?month=10&year=2026")
    assert hpp_res.status_code == 200, hpp_res.text
    hpp_data = hpp_res.json()
    assert hpp_data["totals"]["theoretical_cost"] == 15000.0
    assert hpp_data["totals"]["actual_production_cost"] == 15000.0


@pytest.mark.asyncio
async def test_step4_material_opname_anomaly_guard_and_period_lock(
    client, auth_cookies, db: AsyncSession
):
    client.cookies.update(auth_cookies)
    mi = MasterItem(
        item_name="Gula Pasir",
        category="Bahan Kue",
        satuan_beli="Kg",
        satuan_ecer="Kg",
        satuan_resep="Gram",
        konversi_resep=1000,
        is_stocked=True,
    )
    db.add(mi)
    await db.commit()
    await db.refresh(mi)

    await client.post(
        "/api/v1/inventory/opening-balance",
        json={
            "master_item_id": mi.id,
            "qty": 1000,
            "total_value": 20000,
            "movement_date": "2026-10-01",
        },
    )

    # 1. Selisih ekstrem (>= 50%) ditolak jika belum dikonfirmasi
    bad_op = await client.post(
        "/api/v1/inventory/opname-sessions",
        json={
            "opname_date": "2026-10-10",
            "lines": [{"master_item_id": mi.id, "physical_qty": 200, "is_anomaly_confirmed": False}],
        },
    )
    assert bad_op.status_code == 400

    # 2. Dikonfirmasi -> berhasil dan membuat mutasi opname_adjustment (-800g = -16.000)
    ok_op = await client.post(
        "/api/v1/inventory/opname-sessions",
        json={
            "opname_date": "2026-10-10",
            "performed_by": "Gudang",
            "lines": [{"master_item_id": mi.id, "physical_qty": 200, "is_anomaly_confirmed": True}],
        },
    )
    assert ok_op.status_code == 201, ok_op.text
    assert ok_op.json()["session"]["total_variance_value"] == -16000.0
    assert (await get_item_stock_position(db, mi.id))["qty_base"] == Decimal("200.0000")

    # 3. Kunci periode Oktober 2026 -> opname pada Oktober ditolak (409 Conflict)
    db.add(AccountingPeriodLock(period_year=2026, period_month=10, is_locked=True, locked_by="Owner"))
    await db.commit()

    locked_op = await client.post(
        "/api/v1/inventory/opname-sessions",
        json={
            "opname_date": "2026-10-15",
            "lines": [{"master_item_id": mi.id, "physical_qty": 250, "is_anomaly_confirmed": True}],
        },
    )
    assert locked_op.status_code == 409


@pytest.mark.asyncio
async def test_step5_fefo_lots_reorder_draft_and_telegram_dedup(
    client, auth_cookies, db: AsyncSession, monkeypatch
):
    client.cookies.update(auth_cookies)
    susu = MasterItem(
        item_name="Susu UHT",
        category="Bahan Kue",
        satuan_beli="Liter",
        satuan_ecer="Liter",
        satuan_resep="Ml",
        konversi_resep=1000,
        is_stocked=True,
        min_stock=1500,
    )
    db.add(susu)
    await db.commit()
    await db.refresh(susu)

    # Lot A masuk belakangan tapi expired lebih dekat (2026-10-12), Lot B expired lebih jauh (2026-11-20)
    await client.post(
        "/api/v1/inventory/opening-balance",
        json={
            "master_item_id": susu.id,
            "qty": 1000,
            "total_value": 20000,
            "movement_date": "2026-10-01",
            "expired_date": "2026-11-20",
            "notes": "Lot B",
        },
    )
    await client.post(
        "/api/v1/inventory/opening-balance",
        json={
            "master_item_id": susu.id,
            "qty": 1000,
            "total_value": 20000,
            "movement_date": "2026-10-05",
            "expired_date": "2026-10-12",
            "notes": "Lot A",
        },
    )

    # Buat resep memakai 1.200 Ml Susu UHT lalu produksi 1 unit -> harus habiskan Lot A (1000 Ml) dulu, lalu 200 Ml Lot B
    menu = MenuProduct(
        name="Puding Susu",
        anonymous_name="MENU-501",
        category="Pastry",
        item_type="finished",
        unit="Pcs",
        batch_yield_qty=1.0,
    )
    db.add(menu)
    await db.flush()
    db.add(
        MenuIngredient(
            menu_id=menu.id,
            master_item_id=susu.id,
            ingredient_name="Susu UHT",
            qty=1200.0,
            unit="Ml",
            cost_group="ingredient",
        )
    )
    await db.commit()

    await create_production_batch(
        db,
        {
            "production_date": "2026-10-08",
            "entries": [{"stream_type": "batch_pastry", "menu_product_id": menu.id, "qty_good": 1, "qty_reject": 0}],
        },
        actor="dapur",
    )

    lots = (
        await db.execute(
            select(InventoryLot)
            .where(InventoryLot.master_item_id == susu.id)
            .order_by(InventoryLot.expired_date.asc())
        )
    ).scalars().all()
    assert lots[0].expired_date == date(2026, 10, 12)
    assert lots[0].qty_remaining == Decimal("0.0000")
    assert lots[1].expired_date == date(2026, 11, 20)
    assert lots[1].qty_remaining == Decimal("800.0000")

    # Sisa stok 800 Ml < min_stock 1500 Ml -> cek alerts & buat draft PR reorder (dan cegah duplikat)
    alerts_res = await client.get("/api/v1/inventory/alerts?as_of_date=2026-10-08&expiry_days_ahead=45")
    assert alerts_res.status_code == 200
    a_data = alerts_res.json()
    assert len(a_data["low_stock_items"]) == 1
    assert a_data["low_stock_items"][0]["suggested_order_qty"] == 1
    assert len(a_data["expiring_lots"]) == 1

    pr1 = await client.post("/api/v1/inventory/reorder-draft", json={"as_of_date": "2026-10-08"})
    assert pr1.status_code == 200
    assert pr1.json()["created"] is True

    pr2 = await client.post("/api/v1/inventory/reorder-draft", json={"as_of_date": "2026-10-08"})
    assert pr2.status_code == 200
    assert pr2.json()["created"] is False

    # Alert Telegram terdeduplikasi pada tanggal yang sama
    sent_messages: list[str] = []

    async def _fake_send(chat_id, text, thread_id=None, **kwargs):
        sent_messages.append(text)
        return {"ok": True}

    from app.config import settings
    from app.bot import telegram_client as tg

    monkeypatch.setattr(settings, "request_belanja_chat_id", -100123456)
    monkeypatch.setattr(tg, "send_message", _fake_send)

    t1 = await send_daily_inventory_telegram_alert(db, today_date=date(2026, 10, 8))
    assert t1["sent"] is True
    assert len(sent_messages) == 1

    t2 = await send_daily_inventory_telegram_alert(db, today_date=date(2026, 10, 8))
    assert t2["sent"] is False
    assert t2["reason"] == "already_sent_today"
    assert len(sent_messages) == 1


@pytest.mark.asyncio
async def test_step6_accounting_parallel_cutover_and_locked_period_freeze(
    client, auth_cookies, db: AsyncSession
):
    bca = await _setup_bank_account(db)
    client.cookies.update(auth_cookies)

    mentega = MasterItem(
        item_name="Butter Wysman",
        category="Bahan Kue",
        satuan_beli="Kaleng",
        satuan_ecer="Kaleng",
        satuan_resep="Gram",
        konversi_resep=2000,
        is_stocked=True,
    )
    db.add(mentega)
    await db.commit()
    await db.refresh(mentega)

    # Agustus 2026: opname manual Rp 500.000, saldo ledger Rp 800.000, lalu kunci Agustus
    await client.post(
        "/api/v1/inventory-adjustments",
        json={
            "opname_date": "2026-08-31",
            "adjustment_type": "stock_opname",
            "item_name": "Opname Manual Agustus",
            "amount": 500000,
        },
    )
    await client.post(
        "/api/v1/inventory/opening-balance",
        json={
            "master_item_id": mentega.id,
            "qty": 2000,
            "total_value": 800000,
            "movement_date": "2026-08-15",
        },
    )

    # Mode default = parallel -> Neraca Agustus akun 1-1300 masih pakai manual Rp 500.000
    rep_aug_par = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert _find_acc_nominal(rep_aug_par["neraca"]["aset_lancar"], "1-1300") == 500000.0
    assert rep_aug_par["inventory_parallel"]["mode"] == "parallel"
    assert rep_aug_par["inventory_parallel"]["ledger_end"] == 800000.0
    assert rep_aug_par["inventory_parallel"]["variance_end"] == 300000.0
    _assert_neraca_balanced(rep_aug_par, "Agustus Parallel")

    # Kunci Agustus sebelum cutover
    db.add(AccountingPeriodLock(period_year=2026, period_month=8, is_locked=True, locked_by="Owner"))
    await db.commit()

    # September 2026: beli langsung Rp 400.000 (1000g) & reject waste produksi Rp 120.000
    await save_expenses(
        db,
        [
            {
                "tanggal": "2026-09-05",
                "barang": "Butter Wysman",
                "qty": 1000,
                "unit": "Gram",
                "kategori": "Bahan Kue",
                "harga_satuan": 400,
                "total_harga": 400000,
                "metode_bayar": "Transfer",
                "status_pembayaran": "Lunas",
                "bank_account_id": bca.id,
                "master_item_id": mentega.id,
                "base_qty": 1000,
                "base_unit": "Gram",
                "base_unit_price": 400,
                "review_status": "CONFIRMED",
            }
        ],
        actor="test",
    )

    cake = MenuProduct(
        name="Butter Cake",
        anonymous_name="MENU-601",
        category="Cake",
        item_type="finished",
        unit="Pcs",
        batch_yield_qty=1.0,
    )
    db.add(cake)
    await db.flush()
    db.add(
        MenuIngredient(
            menu_id=cake.id,
            master_item_id=mentega.id,
            ingredient_name="Butter Wysman",
            qty=300.0,
            unit="Gram",
            cost_group="ingredient",
        )
    )
    await db.commit()

    # 1 reject unit * 300g * Rp 400 = Rp 120.000 waste (avg_cost = 1.200.000 / 3.000g = 400)
    await create_production_batch(
        db,
        {
            "production_date": "2026-09-10",
            "entries": [{"stream_type": "batch_pastry", "menu_product_id": cake.id, "qty_good": 0, "qty_reject": 1}],
        },
        actor="dapur",
    )

    # Aktifkan mode ledger dengan cutover 2026-09-01
    sw_res = await client.post(
        "/api/v1/inventory/accounting-mode",
        json={"mode": "ledger", "cutover_date": "2026-09-01"},
    )
    assert sw_res.status_code == 200, sw_res.text

    # Periode terkunci (Agustus) HARUS tetap 500.000 (tidak berubah!)
    rep_aug_after = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert _find_acc_nominal(rep_aug_after["neraca"]["aset_lancar"], "1-1300") == 500000.0
    _assert_neraca_balanced(rep_aug_after, "Agustus Locked After Cutover")

    # Periode terbuka (September) membaca saldo ledger = 800.000 + 400.000 - 120.000 = 1.080.000,
    # waste 120.000 diakui di akun 5-1900, dan Neraca tetap seimbang!
    rep_sep_ledger = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    assert _find_acc_nominal(rep_sep_ledger["neraca"]["aset_lancar"], "1-1300") == 1080000.0
    waste_line = next(
        (ln for ln in rep_sep_ledger["all_accounts"] if ln["account_code"] == "5-1900"),
        None,
    )
    assert waste_line is not None
    assert float(waste_line["total"]) == 120000.0
    _assert_neraca_balanced(rep_sep_ledger, "September Ledger Mode")


@pytest.mark.asyncio
async def test_step7_division_opname_templates_import_export_and_multitoken_search(
    client,
    auth_cookies,
    db: AsyncSession,
):
    import io
    import openpyxl

    client.cookies.update(auth_cookies)

    terigu = MasterItem(
        item_name="Tepung Terigu Protein Sedang",
        category="Bahan Kue",
        satuan_beli="Kg",
        satuan_ecer="Gram",
        satuan_resep="Gram",
        konversi_resep=1000.0,
        default_supplier="PT Bogasari Flour",
        aliases="terigu segitiga biru",
        is_stocked=True,
    )
    box_kue = MasterItem(
        item_name="Box Brownies Uk 20x10",
        category="Kemasan",
        satuan_beli="Pack",
        satuan_ecer="Pcs",
        satuan_resep="Pcs",
        konversi_resep=50.0,
        default_supplier="Toko Kemasan Jaya",
        aliases="dus brownies 20",
        is_stocked=True,
    )
    sirup = MasterItem(
        item_name="Sirup Vanilla Bar",
        category="Bahan Minuman",
        satuan_beli="Botol",
        satuan_ecer="Ml",
        satuan_resep="Ml",
        konversi_resep=750.0,
        default_supplier="Distributor Kopi Nusantara",
        is_stocked=True,
    )
    db.add_all([terigu, box_kue, sirup])
    await db.commit()
    await db.refresh(terigu)
    await db.refresh(box_kue)
    await db.refresh(sirup)

    ob_res = await client.post(
        "/api/v1/inventory/opening-balance",
        json={"master_item_id": terigu.id, "qty": 5000, "unit": "Gram", "total_value": 60000},
    )
    assert ob_res.status_code == 201, ob_res.text

    # 1. Pencarian multi-token di /api/v1/inventory/items (nama, supplier, alias)
    res_box = await client.get("/api/v1/inventory/items", params={"search": "box 10"})
    assert res_box.status_code == 200
    assert [it["master_item_id"] for it in res_box.json()["items"]] == [box_kue.id]

    res_sup = await client.get("/api/v1/inventory/items", params={"search": "bogasari"})
    assert res_sup.status_code == 200
    assert [it["master_item_id"] for it in res_sup.json()["items"]] == [terigu.id]

    res_alias = await client.get("/api/v1/inventory/items", params={"search": "segitiga sedang"})
    assert res_alias.status_code == 200
    assert [it["master_item_id"] for it in res_alias.json()["items"]] == [terigu.id]

    # 2. Akses daftar template divisi sebagai role staff + verifikasi jumlah item per divisi
    staff_headers = {"Authorization": f"Bearer {create_session_token(role='staff')}"}
    tpl_res = await client.get("/api/v1/inventory/opname-templates", headers=staff_headers)
    assert tpl_res.status_code == 200, tpl_res.text
    templates = tpl_res.json()["templates"]
    by_id = {t["id"]: t for t in templates}
    assert by_id["dapur_baker"]["item_count"] == 1
    assert by_id["packing_kasir"]["item_count"] == 1
    assert by_id["barista_minuman"]["item_count"] == 1
    assert by_id["gudang_semua"]["item_count"] == 3

    # 3. Kustomisasi template divisi oleh owner lalu reset kembali ke default
    custom_res = await client.put(
        "/api/v1/inventory/opname-templates",
        json={
            "templates": [
                {
                    "id": "custom_bar",
                    "name": "Area Bar Khusus",
                    "default_staff": "Staf Barista Utama",
                    "schedule_hint": "Harian",
                    "categories": ["Bahan Minuman"],
                    "description": "Khusus cek stok bar",
                }
            ]
        },
    )
    assert custom_res.status_code == 200, custom_res.text
    assert len(custom_res.json()["templates"]) == 1
    assert custom_res.json()["templates"][0]["id"] == "custom_bar"

    reset_res = await client.post("/api/v1/inventory/opname-templates/reset")
    assert reset_res.status_code == 200, reset_res.text
    assert any(t["id"] == "dapur_baker" for t in reset_res.json()["templates"])

    # 4. Ekspor Excel multi-sheet (all_divisions) + single divisi blind_mode=True
    all_xlsx_res = await client.get(
        "/api/v1/inventory/opname-templates/export",
        params={"template_id": "all_divisions", "format": "xlsx", "blind_mode": "true"},
        headers=staff_headers,
    )
    assert all_xlsx_res.status_code == 200, all_xlsx_res.text
    wb_all = openpyxl.load_workbook(io.BytesIO(all_xlsx_res.content))
    assert len(wb_all.sheetnames) >= 5

    baker_xlsx_res = await client.get(
        "/api/v1/inventory/opname-templates/export",
        params={
            "template_id": "dapur_baker",
            "format": "xlsx",
            "blind_mode": "true",
            "opname_date": "2026-10-15",
            "staff_name": "Rina Baker",
        },
        headers=staff_headers,
    )
    assert baker_xlsx_res.status_code == 200, baker_xlsx_res.text
    wb_baker = openpyxl.load_workbook(io.BytesIO(baker_xlsx_res.content))
    ws_baker = wb_baker.active
    assert "Dapur" in ws_baker.title
    # Row 5 header, Row 6 data (terigu only)
    assert ws_baker.cell(row=5, column=9).value == "Qty Fisik"
    assert ws_baker.cell(row=6, column=4).value == "Tepung Terigu Protein Sedang"
    assert ws_baker.cell(row=6, column=8).value == "-"  # blind_mode menyembunyikan saldo sistem

    # Isi Qty Fisik = 4600 dan Catatan Fisik pada Excel lalu unggah ke import-parse
    ws_baker.cell(row=6, column=9, value=4600)
    ws_baker.cell(row=6, column=10, value="Kemasan terbuka sebagian")
    edited_buf = io.BytesIO()
    wb_baker.save(edited_buf)

    parse_res = await client.post(
        "/api/v1/inventory/opname-templates/import-parse",
        files={"file": ("opname_baker.xlsx", edited_buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        headers=staff_headers,
    )
    assert parse_res.status_code == 200, parse_res.text
    pdata = parse_res.json()
    assert pdata["matched_count"] == 1
    assert pdata["parsed_lines"][0]["master_item_id"] == terigu.id
    assert pdata["parsed_lines"][0]["physical_qty"] == 4600.0
    assert pdata["parsed_lines"][0]["notes"] == "Kemasan terbuka sebagian"

    # 5. Staff tidak boleh sinkronisasi ke Stock Opname Akuntansi (403)
    forbidden_res = await client.post(
        "/api/v1/inventory/opname-sessions",
        json={
            "opname_date": "2026-10-15",
            "title": "Opname Dapur & Baker",
            "performed_by": "Rina Baker",
            "sync_to_accounting_opname": True,
            "lines": [{"master_item_id": terigu.id, "physical_qty": 4600, "unit": "Gram"}],
        },
        headers=staff_headers,
    )
    assert forbidden_res.status_code == 403

    # 6. Staff simpan opname divisinya dan nilai finansial tetap termask 0.0
    submit_res = await client.post(
        "/api/v1/inventory/opname-sessions",
        json={
            "opname_date": "2026-10-15",
            "title": "Opname Dapur & Baker",
            "category_filter": "Bahan Kue",
            "performed_by": "Rina Baker",
            "lines": [
                {
                    "master_item_id": terigu.id,
                    "physical_qty": 4600,
                    "unit": "Gram",
                    "notes": "Kemasan terbuka sebagian",
                }
            ],
        },
        headers=staff_headers,
    )
    assert submit_res.status_code == 201, submit_res.text
    sess = submit_res.json()["session"]
    assert sess["line_count"] == 1
    assert sess["total_variance_value"] == 0.0  # dimask untuk staff
    assert sess["lines"][0]["variance_qty"] == -400.0

    # Saldo sirup tetap tidak terpengaruh & posisi terigu menjadi 4600 Gram
    after_items = (await client.get("/api/v1/inventory/items", params={"search": "sirup"})).json()["items"]
    assert len(after_items) == 1 and after_items[0]["master_item_id"] == sirup.id

