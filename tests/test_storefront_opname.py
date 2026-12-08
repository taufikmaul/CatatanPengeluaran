"""
tests/test_storefront_opname.py — Unit & API tests untuk modul Opname Etalase Harian Smartphone (MVP).
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.models.expense_log import ExpenseLog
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
from app.services.storefront_opname_service import (
    DEFAULT_STOREFRONT_SKUS,
    ensure_default_storefront_skus,
    get_daily_opname,
    list_opname_history,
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

    # Hari 2: opening wajib mengambil closing fisik hari 1 (70), bukan expected (76)
    daily_d2 = await get_daily_opname(db, d2)
    d2_line = next(ln for ln in daily_d2["lines"] if ln["sku_id"] == belgian.id)
    assert d2_line["opening_qty"] == 70.0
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

