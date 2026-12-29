"""
tests/test_receipt_resilience.py — Unit & integration test untuk ketahanan
alur scan struk Hermes (progress hemat edit, fallback edit->send, savepoint DB,
dan commit sebelum pesan sukses).
"""
from __future__ import annotations

from datetime import date
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import select

from app.agent.hermes import HermesAgent
from app.models.expense import Expense
from app.models.user import User
from app.services import expense_service


@pytest.mark.asyncio
async def test_handle_receipt_uses_compact_progress_and_falls_back_to_send_message(db):
    user = User(telegram_id=881122, name="Karyawan Test", is_auth=True)
    db.add(user)
    await db.commit()
    await db.refresh(user)

    agent = HermesAgent(db, user_id=user.id, chat_id=-100999111, thread_id=7)
    extracted_payload = {
        "items": [
            {
                "tanggal": "2026-12-27",
                "barang": "Iuran Pemeliharaan SPALD-T",
                "qty": 1,
                "satuan": "Pcs",
                "kategori": "Iuran",
                "harga_satuan": 30000,
                "total_harga": 30000,
                "toko_supplier": "KPP Luna Sauyunan",
                "metode_bayar": "Tunai",
                "status_pembayaran": "Lunas",
                "keterangan": "januari",
            }
        ]
    }

    sent_calls: list[str] = []
    progress_calls: list[tuple[int, str, int]] = []

    async def fake_send_message(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
        sent_calls.append(text)
        return {"ok": True, "result": {"message_id": 501}}

    async def fake_update_progress(chat_id, msg_id, step, status, total_steps=4):
        progress_calls.append((step, status, total_steps))
        return {"ok": True, "result": {"message_id": msg_id}}

    # Simulasi edit_message gagal (mis. pesan terhapus / timeout / 429 habis)
    async def failing_edit_message(chat_id, msg_id, text, reply_markup=None, parse_mode="Markdown"):
        return None

    with (
        patch("app.agent.hermes.tools.tool_extract_image", new_callable=AsyncMock, return_value=extracted_payload),
        patch("app.bot.telegram_client.send_message", side_effect=fake_send_message),
        patch("app.bot.telegram_client.update_progress", side_effect=fake_update_progress),
        patch("app.bot.telegram_client.edit_message", side_effect=failing_edit_message),
    ):
        await agent._handle_receipt("ZmFrZS1pbWc=", "januari", "https://t.me/c/999/7/1", "Karyawan Test")

    # 1. Hanya 1 progress edit (step 2/3, tidak ada "Mengunduh gambar..." & tidak ada "100%")
    assert len(progress_calls) == 1
    assert progress_calls[0][0] == 2
    assert progress_calls[0][2] == 3
    assert "Mengunduh gambar" not in progress_calls[0][1]

    # 2. Pesan awal + fallback send_message untuk hasil sukses
    assert len(sent_calls) == 2
    assert "33%" in sent_calls[0]
    assert "Berhasil Disimpan" in sent_calls[1]
    assert "Iuran Pemeliharaan SPALD-T" in sent_calls[1]

    # 3. Data benar-benar tersimpan di DB
    rows = (await db.execute(select(Expense))).scalars().all()
    assert len(rows) == 1
    assert rows[0].item_name == "Iuran Pemeliharaan SPALD-T"


@pytest.mark.asyncio
async def test_handle_receipt_survives_failed_initial_send_without_keyerror(db):
    user = User(telegram_id=881123, name="Karyawan 2", is_auth=True)
    db.add(user)
    await db.commit()
    await db.refresh(user)

    agent = HermesAgent(db, user_id=user.id, chat_id=-100999111, thread_id=7)
    extracted_payload = {
        "items": [
            {
                "tanggal": "2026-12-27",
                "barang": "Gula Pasir",
                "qty": 1,
                "satuan": "Kg",
                "kategori": "Bahan Kue",
                "harga_satuan": 18000,
                "total_harga": 18000,
                "toko_supplier": "Toko A",
                "metode_bayar": "Tunai",
                "status_pembayaran": "Lunas",
            }
        ]
    }

    send_responses = [
        {"ok": False, "error_code": 429, "description": "Too Many Requests"},
        {"ok": True, "result": {"message_id": 602}},
    ]
    send_mock = AsyncMock(side_effect=send_responses)
    edit_mock = AsyncMock()
    progress_mock = AsyncMock()

    with (
        patch("app.agent.hermes.tools.tool_extract_image", new_callable=AsyncMock, return_value=extracted_payload),
        patch("app.bot.telegram_client.send_message", send_mock),
        patch("app.bot.telegram_client.update_progress", progress_mock),
        patch("app.bot.telegram_client.edit_message", edit_mock),
    ):
        await agent._handle_receipt("ZmFrZS1pbWc=", "", "https://t.me/c/999/7/2", "Karyawan 2")

    assert edit_mock.call_count == 0
    assert send_mock.call_count == 2
    assert "Berhasil Disimpan" in send_mock.call_args_list[1].args[1]


@pytest.mark.asyncio
async def test_handle_receipt_notifies_error_and_rolls_back_on_save_failure(db):
    user = User(telegram_id=881124, name="Karyawan 3", is_auth=True)
    db.add(user)
    await db.commit()
    await db.refresh(user)

    agent = HermesAgent(db, user_id=user.id, chat_id=-100999111, thread_id=7)
    extracted_payload = {
        "items": [
            {
                "tanggal": "2026-12-27",
                "barang": "Regulator Tegangan",
                "qty": 1,
                "satuan": "Pcs",
                "kategori": "Asset",
                "harga_satuan": 497471,
                "total_harga": 497471,
                "toko_supplier": "MOKETA Store",
                "metode_bayar": "Transfer",
                "status_pembayaran": "Lunas",
            }
        ]
    }

    send_mock = AsyncMock(return_value={"ok": True, "result": {"message_id": 701}})
    edit_mock = AsyncMock(return_value={"ok": True, "result": {"message_id": 701}})

    with (
        patch("app.agent.hermes.tools.tool_extract_image", new_callable=AsyncMock, return_value=extracted_payload),
        patch("app.agent.hermes.tools.tool_save_expenses", new_callable=AsyncMock, side_effect=RuntimeError("DB down")),
        patch("app.bot.telegram_client.send_message", send_mock),
        patch("app.bot.telegram_client.edit_message", edit_mock),
    ):
        with pytest.raises(RuntimeError, match="DB down"):
            await agent._handle_receipt("ZmFrZS1pbWc=", "", "https://t.me/c/999/7/3", "Karyawan 3")

    assert agent._error_notified is True
    assert any("Terjadi kendala saat memproses struk" in call.args[2] for call in edit_mock.call_args_list)


@pytest.mark.asyncio
async def test_save_expenses_isolates_side_effect_failures_with_savepoint(db):
    user = User(telegram_id=881125, name="Karyawan 4", is_auth=True)
    db.add(user)
    await db.flush()

    items = [
        {
            "tanggal": date.today().isoformat(),
            "barang": "Coklat Batang",
            "qty": 1,
            "satuan": "Pcs",
            "kategori": "Bahan Kue",
            "harga_satuan": 45000,
            "total_harga": 45000,
            "toko_supplier": "Toko Kue",
            "metode_bayar": "Tunai",
            "status_pembayaran": "Lunas",
        }
    ]

    with (
        patch(
            "app.services.purchase_request_service.auto_match_and_fulfill",
            new_callable=AsyncMock,
            side_effect=RuntimeError("po match boom"),
        ),
        patch(
            "app.services.inventory_service.sync_expense_inventory_effect",
            new_callable=AsyncMock,
            side_effect=RuntimeError("inventory boom"),
        ),
    ):
        saved = await expense_service.save_expenses(db, items, "https://t.me/c/1/2/3", user.id)

    assert len(saved) == 1
    assert saved[0].item_name == "Coklat Batang"
    await db.commit()
    persisted = (await db.execute(select(Expense).where(Expense.id == saved[0].id))).scalar_one()
    assert float(persisted.total_price) == 45000.0


def test_optimize_image_resizes_large_png_to_jpeg():
    import base64
    import io
    from PIL import Image
    from app.utils.image_optimizer import optimize_image_base64_sync

    img = Image.new("RGBA", (3000, 2000), (245, 240, 230, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    orig_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")

    opt_b64, mime = optimize_image_base64_sync(orig_b64, max_dim=1600, quality=82)
    assert mime == "image/jpeg"
    opt_bytes = base64.b64decode(opt_b64)
    with Image.open(io.BytesIO(opt_bytes)) as out_img:
        assert max(out_img.size) == 1600
        assert out_img.format == "JPEG"
        assert out_img.mode == "RGB"


def test_optimize_image_applies_exif_orientation():
    import base64
    import io
    from PIL import Image
    from app.utils.image_optimizer import optimize_image_base64_sync

    img = Image.new("RGB", (800, 400), (255, 255, 255))
    exif = img.getexif()
    exif[274] = 6  # Rotate 90 CW (landscape raw -> portrait receipt)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    orig_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")

    opt_b64, mime = optimize_image_base64_sync(orig_b64, max_dim=1600, quality=82)
    assert mime == "image/jpeg"
    with Image.open(io.BytesIO(base64.b64decode(opt_b64))) as out_img:
        assert out_img.size == (400, 800)


def test_optimize_image_returns_original_on_invalid_bytes():
    from app.utils.image_optimizer import optimize_image_base64_sync

    bad = "bm90LWFuLWltYWdl"  # "not-an-image"
    out_b64, mime = optimize_image_base64_sync(bad)
    assert out_b64 == bad
    assert mime == "image/jpeg"


@pytest.mark.asyncio
async def test_register_webhook_once_skips_duplicate_within_cooldown(tmp_path):
    from app.main import _register_webhook_once

    mock_set = AsyncMock(return_value={"ok": True, "result": True})
    first = await _register_webhook_once(
        "https://example.workers.dev/webhook",
        mock_set,
        cooldown_seconds=60,
        lock_dir=str(tmp_path),
    )
    second = await _register_webhook_once(
        "https://example.workers.dev/webhook",
        mock_set,
        cooldown_seconds=60,
        lock_dir=str(tmp_path),
    )
    assert first == {"ok": True, "result": True}
    assert second is None
    assert mock_set.call_count == 1


@pytest.mark.asyncio
async def test_handle_receipt_logs_stage_timings(db, caplog):
    import logging

    user = User(telegram_id=881126, name="Timing User", is_auth=True)
    db.add(user)
    await db.commit()
    await db.refresh(user)

    agent = HermesAgent(db, user_id=user.id, chat_id=-100999111, thread_id=7)
    agent._download_ms = 120
    extracted_payload = {
        "items": [
            {
                "tanggal": "2026-12-29",
                "barang": "Tepung Cakra",
                "qty": 1,
                "satuan": "Kg",
                "kategori": "Bahan Kue",
                "harga_satuan": 15000,
                "total_harga": 15000,
                "toko_supplier": "Toko A",
                "metode_bayar": "Tunai",
                "status_pembayaran": "Lunas",
            }
        ]
    }

    with (
        caplog.at_level(logging.INFO, logger="app.agent.hermes"),
        patch("app.agent.hermes.tools.tool_extract_image", new_callable=AsyncMock, return_value=extracted_payload),
        patch("app.bot.telegram_client.send_message", new_callable=AsyncMock, return_value={"ok": True, "result": {"message_id": 801}}),
        patch("app.bot.telegram_client.update_progress", new_callable=AsyncMock, return_value={"ok": True, "result": {"message_id": 801}}),
        patch("app.bot.telegram_client.edit_message", new_callable=AsyncMock, return_value={"ok": True, "result": {"message_id": 801}}),
    ):
        await agent._handle_receipt("ZmFrZS1pbWc=", "", "https://t.me/c/999/7/9", "Timing User")

    timing_logs = [r.message for r in caplog.records if "receipt_timing " in r.message]
    assert len(timing_logs) == 1
    assert "outcome=saved" in timing_logs[0]
    assert "download_ms=120" in timing_logs[0]
    assert "ai_ms=" in timing_logs[0]
    assert "db_ms=" in timing_logs[0]
    assert "tg_ms=" in timing_logs[0]
    assert "total_ms=" in timing_logs[0]
