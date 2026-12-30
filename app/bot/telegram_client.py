"""
app/bot/telegram_client.py — Telegram API client (async httpx)
Pengganti UrlFetchApp GAS: sendMessage, editMessage, getFile, dll
"""
import asyncio
import httpx
import base64
import logging
from typing import Any
from app.config import settings

logger = logging.getLogger(__name__)
TELEGRAM_BASE = f"https://api.telegram.org/bot{settings.telegram_token}"
_MAX_TELEGRAM_TEXT_LEN = 4096
_MAX_RETRY_AFTER_SECONDS = 10.0
_MAX_HTTP_ATTEMPTS = 3
_MAX_FALLBACK_MODIFICATIONS = 3


def _truncate_telegram_text(text: str, max_len: int = _MAX_TELEGRAM_TEXT_LEN) -> str:
    """Potong teks agar aman di bawah batas karakter pesan Telegram (4096)."""
    if len(text) <= max_len:
        return text
    suffix = "\n\n...(pesan dipotong karena terlalu panjang)"
    return text[: max_len - len(suffix)].rstrip() + suffix


def _strip_url_buttons(reply_markup: dict | None) -> dict | None:
    """Buang tombol bertipe `url` dari inline keyboard bila Telegram menolak URL (mis. localhost/HTTP)."""
    if not isinstance(reply_markup, dict):
        return None
    kb = reply_markup.get("inline_keyboard")
    if not isinstance(kb, list):
        return None
    cleaned_rows: list[list[dict]] = []
    for row in kb:
        if not isinstance(row, list):
            continue
        kept = [btn for btn in row if isinstance(btn, dict) and not btn.get("url")]
        if kept:
            cleaned_rows.append(kept)
    return {"inline_keyboard": cleaned_rows} if cleaned_rows else None


def _build_retry_payload(
    payload: dict[str, Any], desc: str, *, allow_strip_markup: bool = True
) -> tuple[dict[str, Any], bool]:
    """Sesuaikan payload Telegram saat terjadi error thread, Markdown entity, teks terlalu panjang, atau URL button."""
    low = (desc or "").lower()
    fallback = dict(payload)
    modified = False

    if "message_thread_id" in fallback and "thread" in low:
        fallback.pop("message_thread_id", None)
        modified = True

    if "parse_mode" in fallback and ("parse" in low or "entity" in low):
        fallback.pop("parse_mode", None)
        modified = True

    if "too long" in low and isinstance(fallback.get("text"), str):
        truncated = _truncate_telegram_text(fallback["text"], 4000)
        if truncated != fallback["text"]:
            fallback["text"] = truncated
            fallback.pop("parse_mode", None)
            modified = True

    if allow_strip_markup and "reply_markup" in fallback and (
        "url" in low or "button" in low or "reply_markup" in low
    ):
        stripped = _strip_url_buttons(fallback.get("reply_markup"))
        if stripped is not None and stripped != fallback.get("reply_markup"):
            fallback["reply_markup"] = stripped
        else:
            fallback.pop("reply_markup", None)
        modified = True

    return fallback, modified


def _extract_retry_after(data: dict[str, Any] | None) -> float | None:
    """Ambil nilai retry_after (detik) dari respons Telegram HTTP 429."""
    if not isinstance(data, dict):
        return None
    params = data.get("parameters")
    if isinstance(params, dict) and params.get("retry_after") is not None:
        try:
            wait = float(params["retry_after"])
            return min(max(wait, 0.5), _MAX_RETRY_AFTER_SECONDS)
        except (TypeError, ValueError):
            pass
    return None


async def _post_with_fallbacks(
    *,
    method: str,
    payload: dict[str, Any],
    chat_id: int,
    message_id: int | None = None,
    timeout: float = 15.0,
) -> dict | None:
    """
    Kirim request POST ke Telegram Bot API dengan retry untuk:
    - HTTP 429 Too Many Requests (menghormati `parameters.retry_after`)
    - HTTP 5xx dan error jaringan/timeout sementara
    - Fallback bertahap untuk thread, Markdown entity, teks terlalu panjang, dan URL button
    """
    base_url = _get_base_url()
    url = f"{base_url}/{method}"
    current_payload = dict(payload)
    if isinstance(current_payload.get("text"), str) and len(current_payload["text"]) > _MAX_TELEGRAM_TEXT_LEN:
        current_payload["text"] = _truncate_telegram_text(current_payload["text"], _MAX_TELEGRAM_TEXT_LEN)
        current_payload.pop("parse_mode", None)

    http_attempts = 0
    fallback_mods = 0
    last_data: dict | None = None

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            while True:
                try:
                    res = await client.post(url, json=current_payload)
                except (httpx.TimeoutException, httpx.TransportError) as net_err:
                    http_attempts += 1
                    if http_attempts >= _MAX_HTTP_ATTEMPTS:
                        logger.error(
                            "Telegram %s network failure after %s attempts (chat=%s msg=%s): %s",
                            method,
                            http_attempts,
                            chat_id,
                            message_id,
                            net_err,
                        )
                        return None
                    wait = 0.6 * http_attempts
                    logger.warning(
                        "Telegram %s transient error (%s), retry %s/%s in %.1fs (chat=%s msg=%s)",
                        method,
                        net_err,
                        http_attempts,
                        _MAX_HTTP_ATTEMPTS,
                        wait,
                        chat_id,
                        message_id,
                    )
                    await asyncio.sleep(wait)
                    continue

                data = res.json()
                last_data = data
                if data.get("ok"):
                    return data

                desc = str(data.get("description", ""))
                code = data.get("error_code")

                if "message is not modified" in desc.lower():
                    return data

                # Rate limit (429): tunggu sesuai retry_after lalu ulangi
                if code == 429 and http_attempts < _MAX_HTTP_ATTEMPTS:
                    http_attempts += 1
                    wait = _extract_retry_after(data) or (1.0 * http_attempts)
                    logger.warning(
                        "Telegram %s rate-limited (429), retrying in %.1fs (attempt %s/%s, chat=%s msg=%s): %s",
                        method,
                        wait,
                        http_attempts,
                        _MAX_HTTP_ATTEMPTS,
                        chat_id,
                        message_id,
                        desc,
                    )
                    await asyncio.sleep(wait)
                    continue

                # Error server Telegram sementara (5xx)
                if isinstance(code, int) and code >= 500 and http_attempts < _MAX_HTTP_ATTEMPTS:
                    http_attempts += 1
                    wait = 0.6 * http_attempts
                    logger.warning(
                        "Telegram %s server error (%s), retrying in %.1fs (attempt %s/%s, chat=%s msg=%s): %s",
                        method,
                        code,
                        wait,
                        http_attempts,
                        _MAX_HTTP_ATTEMPTS,
                        chat_id,
                        message_id,
                        desc,
                    )
                    await asyncio.sleep(wait)
                    continue

                logger.warning(
                    "Telegram %s failed (chat=%s msg=%s thread=%s code=%s): %s",
                    method,
                    chat_id,
                    message_id,
                    current_payload.get("message_thread_id"),
                    code,
                    desc,
                )

                if fallback_mods < _MAX_FALLBACK_MODIFICATIONS:
                    next_payload, modified = _build_retry_payload(current_payload, desc)
                    if modified and next_payload != current_payload:
                        current_payload = next_payload
                        fallback_mods += 1
                        continue

                return data
    except Exception as e:
        logger.error("Exception in %s: %s", method, e)
        return last_data


def _get_base_url() -> str:
    """Bangun base URL Telegram API secara dinamis dari settings.telegram_token terbaru."""
    return f"https://api.telegram.org/bot{settings.telegram_token}"


async def send_message(
    chat_id: int,
    text: str,
    thread_id: int | None = None,
    reply_markup: dict | None = None,
    parse_mode: str | None = "Markdown",
) -> dict | None:
    """Kirim pesan Telegram dengan retry rate-limit, transient error, dan fallback entity/thread/URL."""
    payload: dict[str, Any] = {
        "chat_id": chat_id,
        "text": text,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode
    # Chat pribadi (chat_id > 0) tidak menggunakan thread/forum topic
    if thread_id and chat_id < 0:
        payload["message_thread_id"] = thread_id
    if reply_markup:
        payload["reply_markup"] = reply_markup

    return await _post_with_fallbacks(
        method="sendMessage",
        payload=payload,
        chat_id=chat_id,
    )


async def edit_message(
    chat_id: int,
    message_id: int,
    text: str,
    reply_markup: dict | None = None,
    parse_mode: str | None = "Markdown",
) -> dict | None:
    """Edit pesan yang sudah ada dengan retry rate-limit, transient error, dan fallback entity/URL."""
    payload: dict[str, Any] = {
        "chat_id": chat_id,
        "message_id": message_id,
        "text": text,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode
    if reply_markup:
        payload["reply_markup"] = reply_markup

    return await _post_with_fallbacks(
        method="editMessageText",
        payload=payload,
        chat_id=chat_id,
        message_id=message_id,
    )


async def answer_callback_query(callback_query_id: str, text: str = "") -> None:
    """Jawab callback query agar loading spinner hilang."""
    base_url = _get_base_url()
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            await client.post(
                f"{base_url}/answerCallbackQuery",
                json={"callback_query_id": callback_query_id, "text": text},
            )
    except Exception:
        pass


async def update_progress(
    chat_id: int,
    msg_id: int | None,
    step: int,
    status: str,
    total_steps: int = 4,
) -> dict | None:
    """Update progress bar di pesan yang sudah ada. Abaikan jika msg_id kosong."""
    if not msg_id:
        return None
    from app.utils.formatters import build_progress_text
    text = build_progress_text(step, status, total_steps)
    return await edit_message(chat_id, msg_id, text)


async def get_file_base64(file_id: str) -> str | None:
    """
    Download file Telegram (foto/audio) dan return sebagai base64 string.
    Dilengkapi retry singkat untuk gangguan jaringan/timeout sementara.
    """
    base_url = _get_base_url()
    last_err: Exception | None = None
    for attempt in range(1, 3):
        try:
            async with httpx.AsyncClient(timeout=30) as client:
                # 1. Dapatkan file path
                res = await client.get(f"{base_url}/getFile", params={"file_id": file_id})
                data = res.json()
                if not data.get("ok"):
                    logger.error("Telegram getFile failed: %s", data.get("description"))
                    return None
                file_path = (data.get("result") or {}).get("file_path")
                if not file_path:
                    logger.error("Telegram getFile returned empty file_path for file_id=%s", file_id)
                    return None

                # 2. Download file bytes
                file_url = f"https://api.telegram.org/file/bot{settings.telegram_token}/{file_path}"
                file_res = await client.get(file_url)
                if file_res.status_code != 200:
                    logger.error("Telegram file download failed with status %s", file_res.status_code)
                    if file_res.status_code >= 500 and attempt < 2:
                        await asyncio.sleep(0.5)
                        continue
                    return None

                return base64.b64encode(file_res.content).decode("utf-8")
        except (httpx.TimeoutException, httpx.TransportError) as e:
            last_err = e
            logger.warning("Transient error in get_file_base64 (attempt %s/2): %s", attempt, e)
            if attempt < 2:
                await asyncio.sleep(0.5)
                continue
        except Exception as e:
            logger.error("Exception in get_file_base64: %s", e)
            return None
    if last_err:
        logger.error("get_file_base64 failed after retries: %s", last_err)
    return None


_cached_bot_username: str | None = None


async def get_bot_username() -> str | None:
    """Ambil username bot Telegram (dari config atau API getMe, di-cache di memori)."""
    global _cached_bot_username
    configured = (getattr(settings, "telegram_bot_username", "") or "").strip().lstrip("@")
    if configured:
        return configured
    if _cached_bot_username:
        return _cached_bot_username
    token = (getattr(settings, "telegram_token", "") or "").strip()
    if not token or token.startswith("123456:") or token.startswith("123:"):
        return None
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            res = await client.get(f"{_get_base_url()}/getMe")
            if res.status_code == 200:
                data = res.json()
                uname = (data.get("result") or {}).get("username")
                if uname:
                    _cached_bot_username = str(uname).strip().lstrip("@")
                    return _cached_bot_username
    except Exception:
        pass
    return None


async def set_webhook(url: str) -> dict:
    """Set webhook URL ke Telegram (beserta secret_token bila dikonfigurasi)."""
    base_url = _get_base_url()
    payload: dict[str, Any] = {
        "url": url,
        "allowed_updates": ["message", "callback_query"],
    }
    secret = (getattr(settings, "telegram_webhook_secret", "") or "").strip()
    if secret and secret != "change_this_to_a_random_webhook_secret":
        payload["secret_token"] = secret
    async with httpx.AsyncClient(timeout=15) as client:
        res = await client.post(f"{base_url}/setWebhook", json=payload)
        return res.json()


def build_msg_link(
    chat_id: int,
    chat_type: str,
    thread_id: int | None,
    msg_id: int,
    chat_username: str | None = None,
) -> str:
    """Build link langsung ke pesan Telegram."""
    if chat_username:
        if thread_id:
            return f"https://t.me/{chat_username}/{thread_id}/{msg_id}"
        return f"https://t.me/{chat_username}/{msg_id}"

    if chat_type in ("supergroup", "group"):
        clean_id = str(chat_id)
        if clean_id.startswith("-100"):
            clean_id = clean_id[4:]
        elif clean_id.startswith("-"):
            clean_id = clean_id[1:]
        if thread_id:
            return f"https://t.me/c/{clean_id}/{thread_id}/{msg_id}"
        return f"https://t.me/c/{clean_id}/{msg_id}"

    if chat_type == "private":
        if chat_id:
            return f"tg://user?id={chat_id}"
        return "Private Chat"

    return "Private Chat"
