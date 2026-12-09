"""
tests/test_storefront_opname.py — Unit & API tests untuk modul Opname Etalase Harian Smartphone (MVP).
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.models.expense_log import ExpenseLog
from app.models.menu_product import MenuProduct
from app.models.storefront_opname import (
    StorefrontOpnameLine,
    StorefrontOpnameSession,
    StorefrontSku,
)
from app.services.dashboard_auth_service import (
    CSRF_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    create_session_token,
)
from app.services.production_catalog_service import list_production_catalog
from app.services.production_service import (
    create_production_batch,
    delete_production_entry,
    get_base_cake_stock_status,
    update_production_entry,
)
from app.services.storefront_opname_service import (
    DEFAULT_STOREFRONT_SKUS,
    create_storefront_sku,
    ensure_default_storefront_skus,
    get_daily_opname,
    list_opname_history,
    reconcile_storefront_sku_menu_links,
    submit_daily_opname,
)


async def test_ensure_default_storefront_skus_idempotent_and_units(db):
    res1 = await ensure_default_storefront_skus(db)
    assert res1["inserted"] == 47
    assert res1["total_defaults"] == 47

    rows = (await db.execute(select(StorefrontSku).order_by(StorefrontSku.sort_order))).scalars().all()
    assert len(rows) == 47

    slice_skus = [r for r in rows if r.category == "Mille Crepes"]
    assert len(slice_skus) == 3
    assert all(r.unit == "slice" for r in slice_skus)

    other_skus = [r for r in rows if r.category != "Mille Crepes"]
    assert len(other_skus) == 44
    assert all(r.unit == "pcs" for r in other_skus)

    # Toggle salah satu SKU nonaktif dan pastikan pemanggilan ulang tetap idempoten
    target = rows[0]
    target.is_active = False
    await db.flush()

    res2 = await ensure_default_storefront_skus(db)
    assert res2["inserted"] == 0

    refreshed = await db.get(StorefrontSku, target.id)
    assert refreshed is not None
    assert refreshed.is_active is False


async def test_storefront_opname_line_unique_constraint(db):
    await ensure_default_storefront_skus(db)
    sku = (await db.execute(select(StorefrontSku).limit(1))).scalar_one()

    session = StorefrontOpnameSession(opname_date=date(2026, 12, 8), status="draft", actor="staff")
    db.add(session)
    await db.flush()

    line1 = StorefrontOpnameLine(
        session_id=session.id,
        opname_date=session.opname_date,
        sku_id=sku.id,
        sku_name_snapshot=sku.name,
        category_snapshot=sku.category,
        unit_snapshot=sku.unit,
        opening_qty=Decimal("10"),
        closing_physical_qty=None,
    )
    db.add(line1)
    await db.flush()

    line_dup = StorefrontOpnameLine(
        session_id=session.id,
        opname_date=session.opname_date,
        sku_id=sku.id,
        sku_name_snapshot=sku.name,
        category_snapshot=sku.category,
        unit_snapshot=sku.unit,
        opening_qty=Decimal("10"),
    )
    db.add(line_dup)
    with pytest.raises(IntegrityError):
        await db.flush()
    await db.rollback()


async def test_carryover_uses_physical_closing_and_isolates_variance(db):
    await ensure_default_storefront_skus(db)
    belgian = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.name == "Belgian Choco"))
    ).scalar_one()

    d1 = date(2026, 12, 6)
    d2 = date(2026, 12, 7)

    # Hari 1: opening awal 86, keluar 10 -> expected 76; fisik 70 (selisih -6, bukan ekstrem <=30% -> 6/76=7.8%)
    res_d1 = await submit_daily_opname(
        db,
        {
            "opname_date": d1,
            "performed_by": "Kasir A",
            "lines": [
                {
                    "sku_id": belgian.id,
                    "opening_qty": 86,
                    "in_qty": 0,
                    "return_qty": 0,
                    "out_qty": 10,
                    "closing_physical_qty": 70,
                }
            ],
        },
        actor="dashboard:admin",
        role="admin",
    )
    d1_line = next(ln for ln in res_d1["lines"] if ln["sku_id"] == belgian.id)
    assert d1_line["expected_qty"] == 76.0
    assert d1_line["variance_qty"] == -6.0

    # Catat produksi Belgian Choco = 5 pcs pada hari 2 agar stok masuk opname cocok dengan produksi
    await create_production_batch(
        db,
        {
            "production_date": d2,
            "entries": [
                {
                    "stream_type": "batch_pastry",
                    "menu_product_id": belgian.menu_product_id,
                    "qty_good": 5,
                    "qty_reject": 0,
                }
            ],
        },
        actor="test:baker",
    )

    # Hari 2: opening wajib mengambil closing fisik hari 1 (70), bukan expected (76)
    daily_d2 = await get_daily_opname(db, d2)
    d2_line = next(ln for ln in daily_d2["lines"] if ln["sku_id"] == belgian.id)
    assert d2_line["opening_qty"] == 70.0
    assert d2_line["in_qty"] == 5.0
    assert d2_line["production_in_qty"] == 5.0
    assert d2_line["has_prior_closing"] is True
    assert d2_line["prior_closing_date"] == d1.isoformat()
    assert d2_line["closing_physical_qty"] is None

    # Submit hari 2 dengan mencoba manipulasi opening_qty=999 -> harus tetap pakai 70 dari closing fisik
    res_d2 = await submit_daily_opname(
        db,
        {
            "opname_date": d2,
            "performed_by": "Kasir B",
            "lines": [
                {
                    "sku_id": belgian.id,
                    "opening_qty": 999,
                    "in_qty": 5,
                    "return_qty": 1,
                    "return_reason": "Penyok",
                    "out_qty": 4,
                    "closing_physical_qty": 70,
                }
            ],
        },
        actor="dashboard:admin",
        role="admin",
    )
    d2_saved = next(ln for ln in res_d2["lines"] if ln["sku_id"] == belgian.id)
    assert d2_saved["opening_qty"] == 70.0
    assert d2_saved["expected_qty"] == 70.0  # 70 + 5 - 1 - 4
    assert d2_saved["variance_qty"] == 0.0

    # Cek riwayat & filter
    hist_var = await list_opname_history(db, only_variance=True)
    assert [h["opname_date"] for h in hist_var] == [d1.isoformat()]
    hist_ret = await list_opname_history(db, only_return=True)
    assert [h["opname_date"] for h in hist_ret] == [d2.isoformat()]

    # Cek audit log
    logs = (
        await db.execute(select(ExpenseLog).where(ExpenseLog.entity_type == "storefront_opname"))
    ).scalars().all()
    assert len(logs) == 2


async def test_api_anomaly_guard_sequence_lock_rbac_and_csrf(client, db):
    await ensure_default_storefront_skus(db)
    await db.commit()

    skus_resp = await client.get(
        "/api/v1/opname-etalase/skus",
        cookies={SESSION_COOKIE_NAME: create_session_token("staff")},
    )
    assert skus_resp.status_code == 200
    sku_items = skus_resp.json()["items"]
    assert len(sku_items) == 47
    first_sku_id = sku_items[0]["id"]

    staff_cookies = {SESSION_COOKIE_NAME: create_session_token("staff")}
    purchasing_cookies = {SESSION_COOKIE_NAME: create_session_token("purchasing")}
    admin_cookies = {SESSION_COOKIE_NAME: create_session_token("admin")}

    today = date.today()
    yesterday = today - timedelta(days=1)

    # 1. Purchasing ditolak saat submit
    r_forbid = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": today.isoformat(),
            "lines": [{"sku_id": first_sku_id, "closing_physical_qty": 0}],
        },
        cookies=purchasing_cookies,
    )
    assert r_forbid.status_code == 403

    # 2. Staff ditolak saat mengisi tanggal kemarin
    r_staff_old = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": yesterday.isoformat(),
            "lines": [{"sku_id": first_sku_id, "closing_physical_qty": 0}],
        },
        cookies=staff_cookies,
    )
    assert r_staff_old.status_code == 403

    # 3. Admin submit kemarin dengan selisih ekstrem (expected 86 -> fisik 7, selisih -79) tanpa konfirmasi -> 422
    r_anom = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": yesterday.isoformat(),
            "lines": [
                {
                    "sku_id": first_sku_id,
                    "opening_qty": 86,
                    "closing_physical_qty": 7,
                    "is_anomaly_confirmed": False,
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert r_anom.status_code == 422
    assert "selisih ekstrem" in r_anom.json()["detail"].lower()

    # 4. Dengan konfirmasi anomali -> berhasil 200
    r_ok_yest = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": yesterday.isoformat(),
            "performed_by": "Admin",
            "lines": [
                {
                    "sku_id": first_sku_id,
                    "opening_qty": 86,
                    "closing_physical_qty": 7,
                    "is_anomaly_confirmed": True,
                    "notes": "Salah hitung awal",
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert r_ok_yest.status_code == 200

    # 5. Staff submit hari ini (carryover 7) -> berhasil
    r_today = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": today.isoformat(),
            "performed_by": "Kasir Malam",
            "lines": [
                {
                    "sku_id": first_sku_id,
                    "out_qty": 2,
                    "closing_physical_qty": 5,
                }
            ],
        },
        cookies=staff_cookies,
    )
    assert r_today.status_code == 200
    today_line = next(ln for ln in r_today.json()["lines"] if ln["sku_id"] == first_sku_id)
    assert today_line["opening_qty"] == 7.0
    assert today_line["variance_qty"] == 0.0

    # 6. Staff tidak boleh overwrite sesi hari ini yang sudah disubmit
    r_staff_resubmit = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": today.isoformat(),
            "lines": [{"sku_id": first_sku_id, "closing_physical_qty": 4}],
        },
        cookies=staff_cookies,
    )
    assert r_staff_resubmit.status_code == 403

    # 7. Admin pun ditolak edit tanggal kemarin karena hari ini sudah disubmit (sequence lock 409)
    r_seq_lock = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": yesterday.isoformat(),
            "lines": [{"sku_id": first_sku_id, "opening_qty": 86, "closing_physical_qty": 10, "is_anomaly_confirmed": True}],
        },
        cookies=admin_cookies,
    )
    assert r_seq_lock.status_code == 409

    # 8. Kelola SKU: staff dilarang tambah/toggle; admin boleh
    r_sku_staff = await client.post(
        "/api/v1/opname-etalase/skus",
        json={"name": "Dubai Pistachio Bar", "category": "Dubai", "unit": "pcs", "default_price": 45000},
        cookies=staff_cookies,
    )
    assert r_sku_staff.status_code == 403

    r_sku_admin = await client.post(
        "/api/v1/opname-etalase/skus",
        json={"name": "Dubai Pistachio Bar", "category": "Dubai", "unit": "pcs", "default_price": 45000},
        cookies=admin_cookies,
    )
    assert r_sku_admin.status_code == 200
    new_sku_id = r_sku_admin.json()["item"]["id"]

    r_toggle = await client.patch(
        f"/api/v1/opname-etalase/skus/{new_sku_id}/toggle",
        cookies=admin_cookies,
    )
    assert r_toggle.status_code == 200
    assert r_toggle.json()["item"]["is_active"] is False

    # 9. Proteksi CSRF: jika cookie CSRF hadir tetapi header X-CSRF-Token tidak cocok -> 403
    r_csrf = await client.post(
        "/api/v1/opname-etalase/skus",
        json={"name": "Blocked CSRF SKU", "category": "Dubai"},
        cookies={**admin_cookies, CSRF_COOKIE_NAME: "valid-csrf-token"},
        headers={"x-csrf-token": "wrong-token"},
    )
    assert r_csrf.status_code == 403


async def test_opname_telegram_closing_summary_and_reminder_scheduler(client, db, engine, monkeypatch):
    from datetime import datetime
    from unittest.mock import AsyncMock
    from zoneinfo import ZoneInfo
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
    from app.config import settings
    from app.scheduler.jobs import job_send_daily_opname_reminder

    await ensure_default_storefront_skus(db)
    belgian = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.name == "Belgian Choco"))
    ).scalar_one()
    await db.commit()

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr("app.scheduler.jobs.AsyncSessionLocal", session_factory)
    monkeypatch.setattr(settings, "opname_reminder_enabled", True)
    monkeypatch.setattr(settings, "opname_chat_id", "-100777")
    monkeypatch.setattr(settings, "opname_thread_ids", "42")

    send_mock = AsyncMock(return_value={"ok": True, "result": {"message_id": 101}})
    monkeypatch.setattr("app.bot.telegram_client.send_message", send_mock)

    # 1. Reminder jalan jika hari ini belum ada sesi opname submitted
    await job_send_daily_opname_reminder()
    send_mock.assert_awaited_once()
    r_args, _ = send_mock.call_args
    assert r_args[0] == -100777
    assert r_args[2] == 42
    assert "Pengingat Opname Etalase Harian" in r_args[1]

    # 2. Submit opname via API -> kirim ringkasan berisi item retur & selisih
    send_mock.reset_mock()
    today_jkt = datetime.now(ZoneInfo("Asia/Jakarta")).date()
    await create_production_batch(
        db,
        {
            "production_date": today_jkt,
            "entries": [
                {
                    "stream_type": "batch_pastry",
                    "menu_product_id": belgian.menu_product_id,
                    "qty_good": 5,
                    "qty_reject": 0,
                }
            ],
        },
        actor="test:baker",
    )
    await db.commit()
    admin_cookies = {SESSION_COOKIE_NAME: create_session_token("admin")}
    resp = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": today_jkt.isoformat(),
            "performed_by": "Kasir Uji",
            "lines": [
                {
                    "sku_id": belgian.id,
                    "opening_qty": 20,
                    "in_qty": 5,
                    "return_qty": 2,
                    "return_reason": "Basi",
                    "out_qty": 10,
                    "closing_physical_qty": 12,
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert resp.status_code == 200
    assert resp.json()["telegram_sent"] is True
    send_mock.assert_awaited_once()
    s_args, _ = send_mock.call_args
    assert "Rekap Opname Etalase Harian" in s_args[1]
    assert "Belgian Choco" in s_args[1]
    assert "Basi" in s_args[1]
    assert "selisih -1" in s_args[1]

    # 3. Reminder tidak dikirim lagi setelah hari ini tersubmit
    send_mock.reset_mock()
    await job_send_daily_opname_reminder()
    send_mock.assert_not_called()

    # 4. Update config opname via PUT /api/v1/config
    cfg_resp = await client.put(
        "/api/v1/config",
        json={"opname_reminder_hour": 22, "opname_reminder_enabled": False},
        cookies=admin_cookies,
    )
    assert cfg_resp.status_code == 200
    assert settings.opname_reminder_hour == 22
    assert settings.opname_reminder_enabled is False

    # 5. Jika Telegram error saat submit, submit tetap 200 OK (non-blocking)
    failing_mock = AsyncMock(side_effect=RuntimeError("Telegram network down"))
    monkeypatch.setattr("app.bot.telegram_client.send_message", failing_mock)
    resp2 = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": today_jkt.isoformat(),
            "lines": [
                {
                    "sku_id": belgian.id,
                    "opening_qty": 20,
                    "in_qty": 5,
                    "return_qty": 2,
                    "out_qty": 10,
                    "closing_physical_qty": 13,
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert resp2.status_code == 200
    assert resp2.json()["telegram_sent"] is False


async def test_all_products_unified_in_menu_products_and_1to1_link(db):
    await ensure_default_storefront_skus(db)
    skus = (await db.execute(select(StorefrontSku).order_by(StorefrontSku.sort_order))).scalars().all()
    assert len(skus) == 47

    # Semua 47 SKU harus terhubung 1-ke-1 ke MenuProduct di tabel sentral menu_products
    menu_ids = [s.menu_product_id for s in skus]
    assert all(mid is not None for mid in menu_ids)
    assert len(set(menu_ids)) == 47

    linked_menus = (
        await db.execute(select(MenuProduct).where(MenuProduct.id.in_(menu_ids)))
    ).scalars().all()
    assert len(linked_menus) == 47

    # Rekonsiliasi ulang bila ada SKU lama tanpa menu_product_id
    orphan_sku = StorefrontSku(
        code="SF-TEST-ORPHAN",
        name="Orphan Pastry Test",
        normalized_key="orphan pastry test",
        category="Dubai",
        unit="pcs",
        default_price=Decimal("30000"),
        is_active=True,
        sort_order=999,
    )
    db.add(orphan_sku)
    await db.flush()
    assert orphan_sku.menu_product_id is None

    rec = await reconcile_storefront_sku_menu_links(db, ensure_catalog=False)
    assert rec["linked"] == 1
    assert orphan_sku.menu_product_id is not None

    # Membuat SKU baru tanpa menu_product_id otomatis membuat & menghubungkan MenuProduct
    created = await create_storefront_sku(
        db,
        {
            "name": "Pistachio Croissant Special",
            "category": "Dubai",
            "unit": "pcs",
            "default_price": 35000,
        },
        actor="test:admin",
    )
    assert created["menu_product_id"] is not None
    assert created["menu_product_name"] == "Pistachio Croissant Special"

    # Tidak boleh ada 2 SKU aktif memakai menu_product_id yang sama
    with pytest.raises(HTTPException) as exc_dup_menu:
        await create_storefront_sku(
            db,
            {
                "name": "Pistachio Croissant Duplicate Link",
                "category": "Dubai",
                "unit": "pcs",
                "menu_product_id": created["menu_product_id"],
            },
            actor="test:admin",
        )
    assert exc_dup_menu.value.status_code == 409

    # Katalog produksi mengekspos relasi storefront_sku
    prod_cat = await list_production_catalog(db)
    by_menu = {it["id"]: it for it in prod_cat["items"]}
    assert by_menu[created["menu_product_id"]]["storefront_sku_id"] == created["id"]


async def test_opname_in_qty_must_match_production_qty_and_auto_sync(client, db):
    await ensure_default_storefront_skus(db)
    belgian = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.name == "Belgian Choco"))
    ).scalar_one()
    mille_tiramisu = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.name == "Mille Crepes - Tiramisu"))
    ).scalar_one()
    medium_choco = (
        await db.execute(
            select(StorefrontSku).where(
                StorefrontSku.name == "Medium Cake - Fresh Choco Chantily (Choco Dream)"
            )
        )
    ).scalar_one()

    target_date = date(2026, 12, 8)
    # Catat produksi: Belgian Choco (good=10, reject=2), Mille Crepes - Tiramisu (good=6),
    # dan input pakai nama SKU etalase untuk Medium Cake (good=3, reject=1)
    batch_res = await create_production_batch(
        db,
        {
            "production_date": target_date,
            "entries": [
                {
                    "stream_type": "batch_pastry",
                    "menu_product_id": belgian.menu_product_id,
                    "qty_good": 10,
                    "qty_reject": 2,
                    "reject_reason": "Gosong",
                },
                {
                    "stream_type": "batch_pastry",
                    "menu_product_id": mille_tiramisu.menu_product_id,
                    "qty_good": 6,
                    "qty_reject": 0,
                },
                {
                    "stream_type": "cake_ready",
                    "product_name_snapshot": medium_choco.name,
                    "qty_good": 3,
                    "qty_reject": 1,
                    "reject_reason": "Rusak Dekorasi",
                },
            ],
        },
        actor="test:baker",
    )
    await db.commit()

    belgian_entry_id = batch_res["batch"]["entries"][0]["id"]
    # Input nama etalase tetap tersambung ke MenuProduct kanonik
    assert batch_res["batch"]["entries"][2]["menu_product_id"] == medium_choco.menu_product_id

    # 1. get_daily_opname otomatis menyamakan in_qty dengan qty_good produksi (reject tidak ikut masuk)
    daily = await get_daily_opname(db, target_date)
    by_sku = {ln["sku_id"]: ln for ln in daily["lines"]}
    assert by_sku[belgian.id]["in_qty"] == 10.0
    assert by_sku[belgian.id]["production_in_qty"] == 10.0
    assert by_sku[belgian.id]["in_matches_production"] is True
    assert by_sku[mille_tiramisu.id]["in_qty"] == 6.0
    assert by_sku[medium_choco.id]["in_qty"] == 3.0

    # 2. Submit opname dengan in_qty berbeda dari produksi -> ditolak HTTP 422
    admin_cookies = {SESSION_COOKIE_NAME: create_session_token("admin")}
    r_mismatch = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": target_date.isoformat(),
            "lines": [
                {
                    "sku_id": belgian.id,
                    "in_qty": 8,
                    "out_qty": 2,
                    "closing_physical_qty": 6,
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert r_mismatch.status_code == 422
    assert "harus sama dengan stock produksi" in r_mismatch.json()["detail"].lower()

    # 3. Submit opname tanpa mengirim in_qty (otomatis ambil dari produksi) -> berhasil
    r_ok = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": target_date.isoformat(),
            "lines": [
                {
                    "sku_id": belgian.id,
                    "out_qty": 4,
                    "closing_physical_qty": 6,
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert r_ok.status_code == 200
    saved_belgian = next(ln for ln in r_ok.json()["lines"] if ln["sku_id"] == belgian.id)
    assert saved_belgian["in_qty"] == 10.0
    assert saved_belgian["expected_qty"] == 6.0
    assert saved_belgian["variance_qty"] == 0.0

    # 4. Update produksi (10 -> 14) otomatis menyinkronkan in_qty & variance opname hari tersebut
    await update_production_entry(db, belgian_entry_id, {"qty_good": 14}, actor="test:baker")
    await db.commit()

    daily_after_edit = await get_daily_opname(db, target_date)
    after_edit_line = next(ln for ln in daily_after_edit["lines"] if ln["sku_id"] == belgian.id)
    assert after_edit_line["in_qty"] == 14.0
    assert after_edit_line["expected_qty"] == 10.0  # 0 + 14 - 4
    assert after_edit_line["variance_qty"] == -4.0  # fisik 6 - expected 10

    # 5. Hapus entry produksi -> in_qty kembali ke 0 otomatis
    await delete_production_entry(db, belgian_entry_id, actor="test:baker")
    await db.commit()

    daily_after_del = await get_daily_opname(db, target_date)
    after_del_line = next(ln for ln in daily_after_del["lines"] if ln["sku_id"] == belgian.id)
    assert after_del_line["in_qty"] == 0.0
    assert after_del_line["production_in_qty"] == 0.0


async def test_prepared_half_finished_product_unified_and_opname_synced(client, db):
    await ensure_default_storefront_skus(db)

    # 1. Buat SKU opname untuk produk 1/2 jadi yang terhubung ke Cake Stock Coklat - 12 cm pendek (prepared)
    base_coklat_12 = (
        await db.execute(
            select(MenuProduct).where(MenuProduct.name == "Cake Stock Coklat - 12 cm pendek")
        )
    ).scalar_one()
    assert base_coklat_12.item_type == "prepared"

    sku_base = await create_storefront_sku(
        db,
        {
            "name": "Base Cake Coklat 12cm Pendek",
            "category": "Produk 1/2 Jadi",
            "unit": "pcs",
            "menu_product_id": base_coklat_12.id,
        },
        actor="test:admin",
    )
    assert sku_base["menu_product_id"] == base_coklat_12.id

    # 2. Buat SKU baru kategori Produk 1/2 Jadi tanpa menu_product_id -> otomatis buat MenuProduct item_type=prepared
    sku_ganache = await create_storefront_sku(
        db,
        {
            "name": "Ganache Coklat Batch",
            "category": "Produk 1/2 Jadi",
            "unit": "pcs",
        },
        actor="test:admin",
    )
    ganache_menu = await db.get(MenuProduct, sku_ganache["menu_product_id"])
    assert ganache_menu is not None
    assert ganache_menu.item_type == "prepared"
    assert ganache_menu.is_sellable is False

    # 3. Catat produksi cake_stock (1/2 jadi): good=12, reject=2
    target_date = date(2026, 12, 9)
    await create_production_batch(
        db,
        {
            "production_date": target_date,
            "entries": [
                {
                    "stream_type": "cake_stock",
                    "menu_product_id": base_coklat_12.id,
                    "qty_good": 12,
                    "qty_reject": 2,
                    "reject_reason": "Bantat",
                }
            ],
        },
        actor="test:baker",
    )
    await db.commit()

    # Saldo BaseCakeStockView (produced_qty) == 12
    base_status = await get_base_cake_stock_status(db)
    base_item = next(it for it in base_status["items"] if it["base_menu_product_id"] == base_coklat_12.id)
    assert base_item["produced_qty"] == 12.0

    # Opname harian in_qty == 12 dan menolak mismatch
    daily = await get_daily_opname(db, target_date)
    op_line = next(ln for ln in daily["lines"] if ln["sku_id"] == sku_base["id"])
    assert op_line["in_qty"] == 12.0
    assert op_line["production_in_qty"] == 12.0

    admin_cookies = {SESSION_COOKIE_NAME: create_session_token("admin")}
    r_bad = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": target_date.isoformat(),
            "lines": [
                {
                    "sku_id": sku_base["id"],
                    "in_qty": 9,
                    "out_qty": 2,
                    "closing_physical_qty": 10,
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert r_bad.status_code == 422

    r_ok = await client.post(
        "/api/v1/opname-etalase/daily/submit",
        json={
            "opname_date": target_date.isoformat(),
            "lines": [
                {
                    "sku_id": sku_base["id"],
                    "out_qty": 2,
                    "closing_physical_qty": 10,
                }
            ],
        },
        cookies=admin_cookies,
    )
    assert r_ok.status_code == 200
    saved = next(ln for ln in r_ok.json()["lines"] if ln["sku_id"] == sku_base["id"])
    assert saved["in_qty"] == 12.0
    assert saved["expected_qty"] == 10.0



