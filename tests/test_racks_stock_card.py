"""
tests/test_racks_stock_card.py — Test Manajemen Rak (Bahan/Kemasan & Display), Belum Ditempatkan, & 6 Aksi QR Stock Card.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models.fixed_asset import FixedAsset
from app.models.inventory import InventoryMovement
from app.models.master_item import MasterItem, MasterItemPackaging
from app.models.staff_auth import StaffAccount
from app.models.storefront_opname import StorefrontOpnameLine, StorefrontSku
from app.services.dashboard_auth_service import create_session_token
from app.services.inventory_service import create_opening_balance


@pytest.mark.asyncio
async def test_material_rack_lifecycle_six_actions_and_unassigned(client, db):
    # Setup MasterItem: Tepung Terigu (base Gram, 1 Sak = 25000 Gram) + saldo awal global 50000 Gram
    tepung = MasterItem(
        item_name="Tepung Terigu Segitiga",
        category="Bahan Kue",
        satuan_beli="Sak",
        satuan_ecer="Kg",
        satuan_resep="Gram",
        konversi_resep=25000,
        is_stocked=True,
    )
    db.add(tepung)
    await db.flush()
    db.add(
        MasterItemPackaging(
            master_item_id=tepung.id,
            label="Sak 25 Kg",
            purchase_unit="Sak",
            retail_qty=25.0,
            retail_unit="Kg",
            base_qty=25000.0,
            base_unit="Gram",
            is_default=True,
        )
    )
    await db.flush()

    await create_opening_balance(
        db,
        master_item_id=tepung.id,
        qty=2,
        unit="Sak",
        total_value=500000,
        movement_date=date.today(),
    )
    budi_staff = StaffAccount(
        staff_code="STAFF-TEST-10",
        name="Budi Baker",
        role="staff",
        pin_hash="0" * 64,
        pin_salt="0" * 32,
        is_active=True,
        telegram_id=123456789,
    )
    db.add(budi_staff)
    await db.commit()
    await db.refresh(budi_staff)

    mgr_headers = {"Authorization": f"Bearer {create_session_token(role='manager')}"}
    staff_headers = {
        "Authorization": f"Bearer {create_session_token(role='staff', staff_id=budi_staff.id, staff_name=budi_staff.name)}"
    }

    # Staff biasa tidak boleh buat rak (403)
    r_staff_create = await client.post(
        "/api/v1/racks",
        json={"code": "GDG-1", "name": "Rak Gudang", "rack_type": "material", "zone": "gudang"},
        headers=staff_headers,
    )
    assert r_staff_create.status_code == 403

    # Manager membuat Rak Gudang & Rak Dapur
    r_gdg = await client.post(
        "/api/v1/racks",
        json={"code": "GDG-1", "name": "Rak Bahan Gudang", "rack_type": "material", "zone": "gudang"},
        headers=mgr_headers,
    )
    assert r_gdg.status_code == 201
    gdg_rack = r_gdg.json()["rack"]

    r_dpr = await client.post(
        "/api/v1/racks",
        json={"code": "DPR-1", "name": "Rak Bahan Dapur", "rack_type": "material", "zone": "dapur"},
        headers=mgr_headers,
    )
    assert r_dpr.status_code == 201
    dpr_rack = r_dpr.json()["rack"]

    # Assign Tepung ke kedua rak
    r_set_gdg = await client.put(
        f"/api/v1/racks/{gdg_rack['id']}/items",
        json={"items": [{"master_item_id": tepung.id, "tracking_mode": "bom_log"}]},
        headers=mgr_headers,
    )
    assert r_set_gdg.status_code == 200
    gdg_item_id = r_set_gdg.json()["items"][0]["id"]

    r_set_dpr = await client.put(
        f"/api/v1/racks/{dpr_rack['id']}/items",
        json={"items": [{"master_item_id": tepung.id, "tracking_mode": "bom_log"}]},
        headers=mgr_headers,
    )
    assert r_set_dpr.status_code == 200
    dpr_item_id = r_set_dpr.json()["items"][0]["id"]

    # Cek Belum Ditempatkan = 50000 Gram
    r_unassigned = await client.get("/api/v1/racks/unassigned", headers=mgr_headers)
    assert r_unassigned.status_code == 200
    assert r_unassigned.json()["items"][0]["unassigned_qty_base"] == 50000.0

    # Scan QR tanpa login harus ditolak 401
    r_anon = await client.get(f"/api/v1/racks/label/{gdg_rack['qr_token']}")
    assert r_anon.status_code == 401

    # Scan QR sebagai staff tidak menampilkan nilai Rupiah
    r_scan = await client.get(f"/api/v1/racks/label/{gdg_rack['qr_token']}", headers=staff_headers)
    assert r_scan.status_code == 200
    assert "avg_cost_base" not in r_scan.json()["items"][0]

    # 1. RESTOCK 2 Sak di Gudang (tidak boleh menambah receipt baru di InventoryMovement)
    inv_count_before = (await db.execute(select(func.count(InventoryMovement.id)))).scalar()
    r_restock = await client.post(
        f"/api/v1/racks/{gdg_rack['id']}/transactions",
        json={"rack_item_id": gdg_item_id, "action": "restock", "qty": 2, "unit": "Sak"},
        headers=staff_headers,
    )
    assert r_restock.status_code == 201, r_restock.text
    assert r_restock.json()["transaction"]["balance_after_base"] == 50000.0
    inv_count_after = (await db.execute(select(func.count(InventoryMovement.id)))).scalar()
    assert inv_count_after == inv_count_before

    # Setelah restock 2 Sak, Belum Ditempatkan jadi kosong
    r_unassigned2 = await client.get("/api/v1/racks/unassigned", headers=mgr_headers)
    assert r_unassigned2.json()["items"] == []

    # 2. PINDAH 1 Sak dari Gudang ke Dapur
    r_pindah = await client.post(
        f"/api/v1/racks/{gdg_rack['id']}/transactions",
        json={
            "rack_item_id": gdg_item_id,
            "action": "pindah",
            "qty": 1,
            "unit": "Sak",
            "target_rack_id": dpr_rack["id"],
        },
        headers=staff_headers,
    )
    assert r_pindah.status_code == 201, r_pindah.text
    assert r_pindah.json()["transaction"]["balance_after_base"] == 25000.0

    # Cek saldo Dapur jadi 25000 Gram
    r_dpr_detail = await client.get(f"/api/v1/racks/{dpr_rack['id']}", headers=staff_headers)
    assert r_dpr_detail.json()["items"][0]["current_qty_base"] == 25000.0

    # 3. AMBIL 5 Kg di Dapur (mode bom_log -> tidak memotong InventoryMovement dua kali)
    r_ambil = await client.post(
        f"/api/v1/racks/{dpr_rack['id']}/transactions",
        json={"rack_item_id": dpr_item_id, "action": "ambil", "qty": 5, "unit": "Kg", "notes": "Adonan brownies"},
        headers=staff_headers,
    )
    assert r_ambil.status_code == 201
    assert r_ambil.json()["transaction"]["balance_after_base"] == 20000.0
    assert (await db.execute(select(func.count(InventoryMovement.id)))).scalar() == inv_count_before

    # 4. KEMBALIKAN 1000 Gram ke Dapur
    r_kembali = await client.post(
        f"/api/v1/racks/{dpr_rack['id']}/transactions",
        json={"rack_item_id": dpr_item_id, "action": "kembalikan", "qty": 1000, "unit": "Gram"},
        headers=staff_headers,
    )
    assert r_kembali.status_code == 201
    assert r_kembali.json()["transaction"]["balance_after_base"] == 21000.0

    # 5. WASTE 1 Kg di Dapur (harus wajib catatan & sinkron ke InventoryMovement)
    r_waste_no_note = await client.post(
        f"/api/v1/racks/{dpr_rack['id']}/transactions",
        json={"rack_item_id": dpr_item_id, "action": "waste", "qty": 1, "unit": "Kg"},
        headers=staff_headers,
    )
    assert r_waste_no_note.status_code == 400

    r_waste = await client.post(
        f"/api/v1/racks/{dpr_rack['id']}/transactions",
        json={"rack_item_id": dpr_item_id, "action": "waste", "qty": 1, "unit": "Kg", "notes": "Tumpah di meja"},
        headers=staff_headers,
    )
    assert r_waste.status_code == 201
    assert r_waste.json()["transaction"]["balance_after_base"] == 20000.0
    assert r_waste.json()["transaction"]["linked_inventory_movement_id"] is not None

    # 6. OPNAME multi-rak dengan sync_to_global=True harus ditolak agar tidak menghapus stok rak Gudang
    r_opname_multi = await client.post(
        f"/api/v1/racks/{dpr_rack['id']}/transactions",
        json={"rack_item_id": dpr_item_id, "action": "opname", "qty": 19, "unit": "Kg", "sync_to_global": True},
        headers=staff_headers,
    )
    assert r_opname_multi.status_code == 400

    # Opname lokal rak dapur saja diizinkan
    r_opname_local = await client.post(
        f"/api/v1/racks/{dpr_rack['id']}/transactions",
        json={"rack_item_id": dpr_item_id, "action": "opname", "qty": 19, "unit": "Kg", "sync_to_global": False},
        headers=staff_headers,
    )
    assert r_opname_local.status_code == 201
    assert r_opname_local.json()["transaction"]["balance_after_base"] == 19000.0


@pytest.mark.asyncio
async def test_display_rack_opname_syncs_to_daily_storefront_opname(client, db):
    sku = StorefrontSku(
        code="SKU-BRN-1",
        name="Brownies Panggang Ori",
        normalized_key="brownies panggang ori",
        category="Cake Ready",
        unit="pcs",
        default_price=Decimal("45000"),
        is_active=True,
    )
    db.add(sku)
    await db.commit()

    mgr_headers = {"Authorization": f"Bearer {create_session_token(role='manager')}"}
    staff_headers = {"Authorization": f"Bearer {create_session_token(role='staff')}"}

    r_disp = await client.post(
        "/api/v1/racks",
        json={"code": "DSP-1", "name": "Etalase Kue Utama", "rack_type": "display", "zone": "display"},
        headers=mgr_headers,
    )
    assert r_disp.status_code == 201
    rack_id = r_disp.json()["rack"]["id"]

    r_set = await client.put(
        f"/api/v1/racks/{rack_id}/items",
        json={"items": [{"storefront_sku_id": sku.id}]},
        headers=mgr_headers,
    )
    assert r_set.status_code == 200
    rack_item_id = r_set.json()["items"][0]["id"]

    # Restock 10 pcs ke etalase lalu opname jadi 7 pcs
    assert (
        await client.post(
            f"/api/v1/racks/{rack_id}/transactions",
            json={"rack_item_id": rack_item_id, "action": "restock", "qty": 10},
            headers=staff_headers,
        )
    ).status_code == 201

    r_opname = await client.post(
        f"/api/v1/racks/{rack_id}/transactions",
        json={"rack_item_id": rack_item_id, "action": "opname", "qty": 7},
        headers=staff_headers,
    )
    assert r_opname.status_code == 201
    assert r_opname.json()["transaction"]["linked_storefront_opname_id"] is not None

    # Pastikan closing_physical_qty di StorefrontOpnameLine hari ini ikut terisi 7
    sf_line = (
        await db.execute(select(StorefrontOpnameLine).where(StorefrontOpnameLine.sku_id == sku.id))
    ).scalar_one_or_none()
    assert sf_line is not None
    assert float(sf_line.closing_physical_qty) == 7.0


@pytest.mark.asyncio
async def test_asset_linked_rack_and_optional_layer_placement(client, db):
    chiller_asset = FixedAsset(
        asset_code="AST-2026-0009",
        qr_token="qr-ast-chiller-9",
        name="Chiller Showcase Utama",
        asset_group="Pendingin & Showcase",
        location="Area Display Depan",
        purchase_date=date(2026, 6, 1),
        depreciation_start_date=date(2026, 6, 1),
        acquisition_cost=Decimal("12500000"),
    )
    butter = MasterItem(
        item_name="Butter Anchor",
        category="Bahan Kue",
        satuan_beli="Karton",
        satuan_ecer="Gram",
        satuan_resep="Gram",
        konversi_resep=1000,
        is_stocked=True,
    )
    box_pkg = MasterItem(
        item_name="Box Tart 20x20",
        category="Kemasan",
        satuan_beli="Pcs",
        satuan_ecer="Pcs",
        satuan_resep="Pcs",
        konversi_resep=1,
        is_stocked=True,
    )
    db.add_all([chiller_asset, butter, box_pkg])
    await db.commit()
    await db.refresh(chiller_asset)
    await db.refresh(butter)
    await db.refresh(box_pkg)

    mgr_headers = {"Authorization": f"Bearer {create_session_token(role='manager')}"}

    # 1. Manager bisa memilih aset fisik sebagai kandidat rak/display tanpa bocor nilai finansial
    r_cand = await client.get("/api/v1/racks/asset-candidates", headers=mgr_headers)
    assert r_cand.status_code == 200
    cands = r_cand.json()["assets"]
    assert len(cands) == 1
    assert cands[0]["asset_code"] == "AST-2026-0009"
    assert cands[0]["suggested_rack_type"] == "display"
    assert cands[0]["suggested_zone"] == "display"
    assert "acquisition_cost" not in cands[0]

    # 2. Buat rak bahan/kemasan yang ditautkan ke asset fisik (aset chiller boleh dipakai utk bahan/kemasan)
    r_create = await client.post(
        "/api/v1/racks",
        json={
            "code": "AST-2026-0009",
            "name": "Chiller Bahan Dapur",
            "rack_type": "material",
            "zone": "dapur",
            "fixed_asset_id": chiller_asset.id,
        },
        headers=mgr_headers,
    )
    assert r_create.status_code == 201
    rack_data = r_create.json()["rack"]
    rack_id = rack_data["id"]
    qr_token = rack_data["qr_token"]
    assert rack_data["fixed_asset_id"] == chiller_asset.id
    assert rack_data["asset_code"] == "AST-2026-0009"
    assert rack_data["asset_name"] == "Chiller Showcase Utama"

    # 3. Assign item dengan penempatan layer opsional (1 pakai layer, 1 tanpa layer)
    r_set = await client.put(
        f"/api/v1/racks/{rack_id}/items",
        json={
            "items": [
                {"master_item_id": butter.id, "layer_label": "Layer 1 (Atas)"},
                {"master_item_id": box_pkg.id, "layer_label": None},
            ]
        },
        headers=mgr_headers,
    )
    assert r_set.status_code == 200
    items_resp = {it["master_item_id"]: it for it in r_set.json()["items"]}
    assert items_resp[butter.id]["layer_label"] == "Layer 1 (Atas)"
    assert items_resp[box_pkg.id]["layer_label"] is None

    # 4. Verifikasi QR label endpoint mengembalikan asset link + item_entries per layer
    r_qr = await client.get(f"/api/v1/racks/label/{qr_token}", headers=mgr_headers)
    assert r_qr.status_code == 200
    qr_rack = r_qr.json()["rack"]
    assert qr_rack["asset_code"] == "AST-2026-0009"
    assert {"name": "Butter Anchor", "layer_label": "Layer 1 (Atas)"} in qr_rack["item_entries"]
    assert {"name": "Box Tart 20x20", "layer_label": None} in qr_rack["item_entries"]
