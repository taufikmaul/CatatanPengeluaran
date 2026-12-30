"""
tests/test_telegram_staff_link_and_notifications.py — Test wajib konek Telegram pegawai & notifikasi per inputan.
"""
from __future__ import annotations

from datetime import date
from unittest.mock import AsyncMock, patch

import pytest

from app.config import settings
from app.models.master_item import MasterItem
from app.models.storage_rack import StorageRack, StorageRackItem
from app.services.dashboard_auth_service import create_session_token
from app.services.staff_auth_service import create_staff_account


@pytest.mark.asyncio
async def test_staff_must_link_telegram_before_input_and_receives_notifications(client, db):
    # 1. Buat akun staf & rak contoh
    staff = await create_staff_account(
        db, staff_code="ani", name="Ani Baker", role="staff", pin="1234"
    )
    tepung = MasterItem(
        item_name="Gula Halus",
        category="Bahan Kue",
        satuan_beli="Kg",
        satuan_ecer="Gram",
        satuan_resep="Gram",
        konversi_resep=1000,
        is_stocked=True,
    )
    db.add(tepung)
    await db.flush()

    rack = StorageRack(
        code="DPR-TG1",
        name="Rak Gula Dapur",
        rack_type="material",
        zone="dapur",
        qr_token="qr-tg-test-1",
    )
    db.add(rack)
    await db.flush()

    rack_item = StorageRackItem(
        rack_id=rack.id,
        item_kind="master_item",
        master_item_id=tepung.id,
        current_qty_base=5000,
        tracking_mode="bom_log",
    )
    db.add(rack_item)
    await db.commit()

    staff_headers = {
        "Authorization": f"Bearer {create_session_token(role='staff', staff_id=staff.id, staff_name=staff.name)}"
    }
    admin_headers = {"Authorization": f"Bearer {create_session_token(role='admin')}"}

    # 2. Sebelum konek Telegram: /auth/status melaporkan telegram_connected=False
    r_status = await client.get("/api/v1/auth/status", headers=staff_headers)
    assert r_status.status_code == 200
    assert r_status.json()["telegram_connected"] is False

    # Transaksi rak wajib ditolak 403 sebelum konek Telegram
    r_blocked = await client.post(
        f"/api/v1/racks/{rack.id}/transactions",
        json={"rack_item_id": rack_item.id, "action": "ambil", "qty": 500, "unit": "Gram"},
        headers=staff_headers,
    )
    assert r_blocked.status_code == 403
    assert "Telegram" in r_blocked.json()["detail"]

    # 3. Buat token tautan Telegram & selesaikan via webhook /start link_<token>
    with patch("app.bot.telegram_client.get_bot_username", new=AsyncMock(return_value="hcteams_bot")):
        r_link = await client.post("/api/v1/auth/telegram/link-token", headers=staff_headers)
    assert r_link.status_code == 200
    link_token = r_link.json()["token"]
    assert r_link.json()["deep_link"] == f"https://t.me/hcteams_bot?start=link_{link_token}"

    with patch("app.bot.telegram_client.send_message", new=AsyncMock(return_value={"ok": True})) as mock_tg_send:
        r_hook = await client.post(
            "/webhook",
            json={
                "update_id": 1001,
                "message": {
                    "message_id": 55,
                    "from": {"id": 987654321, "first_name": "Ani", "username": "ani_baker"},
                    "chat": {"id": 987654321, "type": "private"},
                    "text": f"/start link_{link_token}",
                },
            },
        )
    assert r_hook.status_code == 200
    assert mock_tg_send.await_count == 1
    assert "berhasil terhubung" in mock_tg_send.await_args.args[1]

    # Token sekali pakai: ulang link dengan token sama harus gagal
    with patch("app.bot.telegram_client.send_message", new=AsyncMock(return_value={"ok": True})) as mock_tg_replay:
        await client.post(
            "/webhook",
            json={
                "update_id": 1002,
                "message": {
                    "message_id": 56,
                    "from": {"id": 987654321, "first_name": "Ani", "username": "ani_baker"},
                    "chat": {"id": 987654321, "type": "private"},
                    "text": f"/start link_{link_token}",
                },
            },
        )
    assert "tidak valid" in mock_tg_replay.await_args.args[1].lower()

    # 4. Setelah terhubung: /auth/status -> telegram_connected=True & @ani_baker
    r_status2 = await client.get("/api/v1/auth/status", headers=staff_headers)
    assert r_status2.json()["telegram_connected"] is True
    assert r_status2.json()["telegram_username"] == "ani_baker"

    # 5. Transaksi rak berhasil & mengirim notif ke DM pegawai + grup report
    with (
        patch.object(settings, "report_chat_id", "-10011223344"),
        patch.object(settings, "report_thread_id", 7),
        patch("app.bot.telegram_client.send_message", new=AsyncMock(return_value={"ok": True})) as mock_notif,
    ):
        r_tx = await client.post(
            f"/api/v1/racks/{rack.id}/transactions",
            json={
                "rack_item_id": rack_item.id,
                "action": "ambil",
                "qty": 500,
                "unit": "Gram",
                "notes": "Bikin buttercream",
            },
            headers=staff_headers,
        )
    assert r_tx.status_code == 201, r_tx.text
    sent_chats = [call.kwargs.get("chat_id") for call in mock_notif.await_args_list]
    assert 987654321 in sent_chats
    assert -10011223344 in sent_chats

    # 6. Input request belanja juga mengirim DM konfirmasi ke pegawai
    with patch("app.bot.telegram_client.send_message", new=AsyncMock(return_value={"ok": True})) as mock_req_dm:
        r_pr = await client.post(
            "/api/v1/requests",
            json={
                "title": "Restock Gula",
                "item_name": "Gula Halus",
                "qty": 2,
                "unit": "Kg",
                "request_date": date.today().isoformat(),
                "status": "DRAFT",
            },
            headers=staff_headers,
        )
    assert r_pr.status_code == 201, r_pr.text
    assert any(c.kwargs.get("chat_id") == 987654321 for c in mock_req_dm.await_args_list)

    # 7. Owner dapat memutus koneksi Telegram staf
    r_unlink = await client.delete(
        f"/api/v1/staff/{staff.id}/telegram-link", headers=admin_headers
    )
    assert r_unlink.status_code == 200
    assert r_unlink.json()["item"]["telegram_connected"] is False
