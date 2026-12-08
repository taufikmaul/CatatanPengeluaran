"""
tests/test_production_hermes_and_scheduler.py - Uji flow Hermes Telegram (teks/VN/foto, klarifikasi ukuran Custom,
konfirmasi idempoten) serta scheduler reminder harian produksi.
"""
from __future__ import annotations

from datetime import date
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import func, select

from app.agent.hermes import HermesAgent
from app.agent.intent import Intent, classify_intent
from app.agent.memory import get_user_context
from app.bot.callbacks import handle_callback_query
from app.config import settings
from app.models.menu_product import MenuProduct
from app.models.production import ProductionEntry
from app.models.user import User
from app.scheduler.jobs import job_send_daily_production_reminder
from app.services.production_catalog_service import sync_production_catalog


def test_classify_intent_produksi():
    intent, param = classify_intent("/produksi bogel belgian 10, cake stock coklat 12 pendek 20")
    assert intent == Intent.CMD_PRODUKSI
    assert "bogel belgian 10" in param

    intent2, _ = classify_intent("Produksi hari ini bogel belgian 5")
    assert intent2 == Intent.CMD_PRODUKSI


@pytest.mark.asyncio
async def test_hermes_production_clarify_size_and_idempotent_confirm(db, monkeypatch):
    await sync_production_catalog(db)
    user = User(telegram_id=880011, name="Baker Ani", is_auth=True)
    db.add(user)
    await db.commit()

    sent_messages: list[dict] = []
    edited_messages: list[dict] = []

    async def fake_send(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
        msg_id = 500 + len(sent_messages)
        sent_messages.append(
            {"chat_id": chat_id, "text": text, "thread_id": thread_id, "reply_markup": reply_markup, "msg_id": msg_id}
        )
        return {"ok": True, "result": {"message_id": msg_id}}

    async def fake_edit(chat_id, message_id, text, reply_markup=None, parse_mode="Markdown"):
        edited_messages.append(
            {"chat_id": chat_id, "message_id": message_id, "text": text, "reply_markup": reply_markup}
        )
        return {"ok": True}

    monkeypatch.setattr("app.bot.telegram_client.send_message", fake_send)
    monkeypatch.setattr("app.bot.telegram_client.edit_message", fake_edit)
    monkeypatch.setattr("app.bot.telegram_client.update_progress", AsyncMock())
    monkeypatch.setattr("app.bot.telegram_client.answer_callback_query", AsyncMock())

    # 1. Kirim input berisi Custom tanpa ukuran + Cake Ready
    agent = HermesAgent(db, user.id, chat_id=-100999, thread_id=77)
    await agent.process(
        text="/produksi bogel belgian 5, custom strawberry cheese 2",
        msg_link="https://t.me/c/999/77/1",
        sender_name="Baker Ani",
    )
    await db.commit()

    ctx = await get_user_context(db, user.id)
    draft = ctx["pending_action"]
    assert draft["type"] == "production_draft"
    assert draft["validation"]["needs_size_indices"] == [1]
    draft_id = draft["draft_id"]

    # Preview meminta pilihan ukuran (belum ada tombol Simpan)
    last_edit = edited_messages[-1]
    assert "Pilih ukuran loyang" in last_edit["text"]
    msg_id = last_edit["message_id"]

    # 2. User memilih ukuran 16 cm via inline button
    cb_size = {
        "id": "cb-1",
        "from": {"id": 880011, "first_name": "Baker Ani"},
        "message": {"chat": {"id": -100999}, "message_id": msg_id, "message_thread_id": 77},
        "data": f"prod_sz:{user.id}:{draft_id}:1:16 cm",
    }
    await handle_callback_query(cb_size, db)
    await db.commit()

    ctx2 = await get_user_context(db, user.id)
    assert ctx2["pending_action"]["validation"]["needs_size_indices"] == []
    assert "Simpan Produksi" in str(edited_messages[-1]["reply_markup"])

    # 3. User klik Simpan Produksi dua kali (klik ganda harus idempoten)
    cb_confirm = {
        "id": "cb-2",
        "from": {"id": 880011, "first_name": "Baker Ani"},
        "message": {"chat": {"id": -100999}, "message_id": msg_id, "message_thread_id": 77},
        "data": f"prod_ok:{user.id}:{draft_id}",
    }
    await handle_callback_query(cb_confirm, db)
    await db.commit()
    await handle_callback_query(cb_confirm, db)
    await db.commit()

    cnt = (await db.execute(select(func.count(ProductionEntry.id)))).scalar()
    assert cnt == 2
    assert "sudah diproses" in edited_messages[-1]["text"]


@pytest.mark.asyncio
async def test_hermes_production_topic_photo_and_voice_routing(db, monkeypatch):
    await sync_production_catalog(db)
    user = User(telegram_id=880022, name="Baker Budi", is_auth=True)
    db.add(user)
    await db.commit()

    monkeypatch.setattr(settings, "produksi_thread_ids", "88")
    monkeypatch.setattr("app.bot.telegram_client.send_message", AsyncMock(return_value={"ok": True, "result": {"message_id": 601}}))
    monkeypatch.setattr("app.bot.telegram_client.edit_message", AsyncMock(return_value={"ok": True}))
    monkeypatch.setattr("app.bot.telegram_client.update_progress", AsyncMock())

    mock_extract = AsyncMock(
        return_value={
            "error": False,
            "production_date": date.today().isoformat(),
            "notes": "Papan tulis pagi",
            "items": [
                {
                    "stream_type": "cake_stock",
                    "product_name": "Cake Stock Coklat - 12 cm pendek",
                    "flavor": "Coklat",
                    "size_label": "12 cm pendek",
                    "qty_good": 30,
                    "qty_reject": 1,
                    "reject_reason": "Gosong",
                }
            ],
        }
    )

    with patch("app.services.production_ai_service.extract_production_from_image", mock_extract):
        agent = HermesAgent(db, user.id, chat_id=-100999, thread_id=88)
        await agent.process(has_photo=True, photo_base64="ZmFrZQ==", caption="", sender_name="Baker Budi")
        await db.commit()

    mock_extract.assert_awaited_once()
    ctx = await get_user_context(db, user.id)
    assert ctx["pending_action"]["source_channel"] == "telegram_photo"
    assert ctx["pending_action"]["items"][0]["qty_good"] == 30.0
    assert ctx["pending_action"]["items"][0]["qty_reject"] == 1.0

    mock_voice = AsyncMock(
        return_value={
            "error": False,
            "production_date": date.today().isoformat(),
            "notes": None,
            "items": [
                {
                    "stream_type": "batch_pastry",
                    "product_name": "Petite - Dubai Chewy",
                    "qty_good": 24,
                    "qty_reject": 0,
                }
            ],
        }
    )
    with patch("app.services.production_ai_service.extract_production_from_voice", mock_voice):
        agent_v = HermesAgent(db, user.id, chat_id=-100999, thread_id=88)
        await agent_v.process(has_voice=True, voice_base64="b2dn", sender_name="Baker Budi")
        await db.commit()

    mock_voice.assert_awaited_once()
    ctx_v = await get_user_context(db, user.id)
    assert ctx_v["pending_action"]["source_channel"] == "telegram_voice"
    assert ctx_v["pending_action"]["items"][0]["product_name_snapshot"] == "Petite - Dubai Chewy"


@pytest.mark.asyncio
async def test_daily_production_reminder_scheduler(db, engine, monkeypatch):
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
    from app.services.production_service import create_production_batch

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr("app.scheduler.jobs.AsyncSessionLocal", session_factory)
    monkeypatch.setattr(settings, "produksi_reminder_enabled", True)
    monkeypatch.setattr(settings, "produksi_chat_id", "-100555")
    monkeypatch.setattr(settings, "produksi_thread_ids", "99")

    send_mock = AsyncMock(return_value={"ok": True})
    monkeypatch.setattr("app.bot.telegram_client.send_message", send_mock)

    await job_send_daily_production_reminder()
    send_mock.assert_awaited_once()
    args, kwargs = send_mock.call_args
    assert args[0] == -100555
    assert args[2] == 99
    assert "Pengingat Catatan Produksi Harian" in args[1]

    # Jika hari ini sudah ada catatan produksi -> skip reminder
    send_mock.reset_mock()
    today_jkt = datetime.now(ZoneInfo("Asia/Jakarta")).date()
    await create_production_batch(
        db,
        {
            "production_date": today_jkt,
            "entries": [{"stream_type": "custom", "flavor": "Belgian Choco", "size_label": "14 cm", "qty_good": 2}],
        },
    )
    await db.commit()
    await job_send_daily_production_reminder()
    send_mock.assert_not_called()

    # Jika reminder dinonaktifkan -> tidak kirim
    send_mock.reset_mock()
    monkeypatch.setattr(settings, "produksi_reminder_enabled", False)
    await job_send_daily_production_reminder()
    send_mock.assert_not_called()
