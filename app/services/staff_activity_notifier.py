"""
app/services/staff_activity_notifier.py — Notifikasi Telegram otomatis untuk setiap inputan pegawai (DM pegawai + ringkasan grup/Owner).
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.bot import telegram_client as tg
from app.config import settings
from app.models.staff_auth import StaffAccount

logger = logging.getLogger(__name__)
WIB_TZ = timezone(timedelta(hours=7))


def _now_wib_str() -> str:
    return datetime.now(WIB_TZ).strftime("%d/%m/%Y %H:%M WIB")


def _parse_chat_id(raw: str | None) -> int | None:
    if not raw:
        return None
    first = str(raw).split(",")[0].strip()
    if not first:
        return None
    try:
        return int(first)
    except ValueError:
        return None


def _resolve_group_target(channel: str) -> tuple[int | None, int | None]:
    """Tentukan target chat_id & thread_id grup/Owner berdasarkan jenis aktivitas."""
    if channel == "produksi":
        chat_id, thread_id = settings.get_produksi_target_chat_and_thread()
        if chat_id is not None:
            return chat_id, thread_id
    if channel == "opname":
        chat_id, thread_id = settings.get_opname_target_chat_and_thread()
        if chat_id is not None:
            return chat_id, thread_id

    chat_id = _parse_chat_id(settings.report_chat_id) or _parse_chat_id(settings.dashboard_pin_chat_id)
    thread_id = settings.report_thread_id if _parse_chat_id(settings.report_chat_id) else settings.dashboard_pin_thread_id
    return chat_id, thread_id


def _esc(val: Any) -> str:
    s = str(val or "-")
    return s.replace("*", "").replace("_", " ").replace("`", "'")


async def notify_staff_activity(
    db: AsyncSession,
    *,
    actor_info: dict[str, Any] | None,
    title: str,
    lines: list[str],
    channel: str = "report",
    send_group: bool = True,
    send_personal: bool = True,
) -> dict[str, bool]:
    """
    Kirim notifikasi Telegram non-blocking/non-fatal atas inputan pegawai:
    1. Bukti/konfirmasi DM langsung ke Telegram pegawai bila akun staf tertaut.
    2. Ringkasan aktivitas ke grup/Owner target sesuai channel.
    """
    info = actor_info or {}
    staff_id = info.get("staff_id")
    actor_name = _esc(info.get("actor_name") or info.get("role") or "Staf")
    staff: StaffAccount | None = None
    if staff_id:
        try:
            staff = await db.get(StaffAccount, int(staff_id))
        except Exception:
            staff = None

    tg_handle = ""
    if staff and staff.telegram_username:
        tg_handle = f" (@{_esc(staff.telegram_username)})"

    body_lines = "\n".join(lines)
    timestamp_str = _now_wib_str()

    personal_sent = False
    group_sent = False
    staff_chat_id = int(staff.telegram_id) if (staff and staff.telegram_id) else None

    if send_personal and staff_chat_id is not None:
        dm_text = (
            f"✅ *Konfirmasi Input · {_esc(title)}*\n"
            f"👤 *Pegawai:* {actor_name}{tg_handle}\n"
            f"{body_lines}\n"
            f"🕒 `{timestamp_str}`"
        )
        try:
            res = await tg.send_message(chat_id=staff_chat_id, text=dm_text)
            personal_sent = bool(isinstance(res, dict) and res.get("ok"))
        except Exception as exc:
            logger.warning("Gagal kirim DM konfirmasi Telegram ke staff=%s: %s", staff_id, exc)

    if send_group:
        group_chat_id, group_thread_id = _resolve_group_target(channel)
        if group_chat_id is not None and (group_chat_id != staff_chat_id or not personal_sent):
            grp_text = (
                f"🔔 *Aktivitas Pegawai · {_esc(title)}*\n"
                f"👤 *Pelaku:* {actor_name}{tg_handle}\n"
                f"{body_lines}\n"
                f"🕒 `{timestamp_str}`"
            )
            try:
                res = await tg.send_message(
                    chat_id=group_chat_id,
                    text=grp_text,
                    thread_id=group_thread_id,
                )
                group_sent = bool(isinstance(res, dict) and res.get("ok"))
            except Exception as exc:
                logger.warning("Gagal kirim notif grup Telegram channel=%s: %s", channel, exc)

    return {"personal_sent": personal_sent, "group_sent": group_sent}
