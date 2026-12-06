"""
app/services/ai_error_log_service.py — Pencatatan & query log error penggunaan provider AI.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
import logging
import re
from typing import Any, Callable, Iterator

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database.connection import AsyncSessionLocal
from app.models.ai_error_log import AiErrorLog

logger = logging.getLogger(__name__)

PROVIDER_LABELS: dict[str, str] = {
    "sumopod": "Hermes AI & Sumopod",
    "openrouter": "OpenRouter",
}

OPERATION_LABELS: dict[str, str] = {
    "extract_text": "Ekstraksi Teks (Hermes AI)",
    "extract_image": "Ekstraksi Foto Struk (Hermes AI / OCR)",
    "extract_voice": "Transkripsi Voice Note (Hermes AI)",
    "autofix_categories": "Auto-Fix Kategori (Hermes AI)",
    "extract": "Ekstraksi AI (Sumopod)",
    "ai_analysis": "Analisis Keuangan AI",
    "ai_chat": "AI Chatbot Keuangan",
    "incoming_account_mapping": "Pemetaan Rekening Masuk AI",
    "config_test": "Uji Konfigurasi",
}

_SENSITIVE_TOKEN_RE = re.compile(
    r"(Bearer\s+)[A-Za-z0-9._\-]+|\b(sk-(?:or-)?[A-Za-z0-9_\-]{6,})",
    re.IGNORECASE,
)

_ai_error_db_ctx: ContextVar[AsyncSession | None] = ContextVar("ai_error_db_ctx", default=None)
_ai_operation_ctx: ContextVar[str | None] = ContextVar("ai_operation_ctx", default=None)


@contextmanager
def ai_error_db_context(db: AsyncSession | None) -> Iterator[None]:
    """Ikat AsyncSession aktif agar pemanggil layanan AI otomatis mencatat error ke DB yang sama."""
    token = _ai_error_db_ctx.set(db)
    try:
        yield
    finally:
        _ai_error_db_ctx.reset(token)


@contextmanager
def ai_operation_context(operation: str) -> Iterator[None]:
    """Ikat nama operasi AI aktif (mis. extract_image, extract_text) untuk konteks log error."""
    token = _ai_operation_ctx.set(operation)
    try:
        yield
    finally:
        _ai_operation_ctx.reset(token)


def get_current_ai_operation(default: str = "extract") -> str:
    """Ambil nama operasi AI aktif dari ContextVar."""
    return _ai_operation_ctx.get() or default


def _utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _format_utc_iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def sanitize_sensitive_text(text: str | None, max_len: int = 500) -> str:
    """Hapus kredensial/API key dari pesan error dan batasi panjangnya."""
    if not text:
        return ""
    cleaned = _SENSITIVE_TOKEN_RE.sub(
        lambda m: f"{m.group(1)}[REDACTED]" if m.group(1) else "[REDACTED]",
        str(text),
    )
    cleaned = " ".join(cleaned.split())
    if len(cleaned) > max_len:
        return cleaned[: max_len - 3].rstrip() + "..."
    return cleaned


def sanitize_endpoint_url(url: str | None) -> str | None:
    """Ambil URL tanpa query string/fragment agar aman disimpan ke log."""
    raw = (url or "").strip()
    if not raw:
        return None
    base = raw.split("?", 1)[0].split("#", 1)[0].strip()
    return base[:255] or None


def serialize_ai_error_log(row: AiErrorLog) -> dict[str, Any]:
    """Ubah baris AiErrorLog menjadi payload JSON terstruktur untuk API & UI."""
    provider_id = settings.normalize_ai_provider(row.provider, fallback="sumopod")
    op_key = (row.operation or "runtime").strip()
    return {
        "id": row.id,
        "provider": provider_id,
        "provider_label": PROVIDER_LABELS.get(provider_id, provider_id),
        "operation": op_key,
        "operation_label": OPERATION_LABELS.get(op_key, op_key),
        "model_name": row.model_name,
        "endpoint_url": row.endpoint_url,
        "status_code": row.status_code,
        "error_type": row.error_type,
        "error_message": row.error_message,
        "details": row.details,
        "created_at": _format_utc_iso(row.created_at),
    }


async def record_ai_error(
    *,
    provider: str,
    operation: str,
    error_message: str,
    error_type: str = "runtime_error",
    model_name: str | None = None,
    endpoint_url: str | None = None,
    status_code: int | None = None,
    details: str | None = None,
    db: AsyncSession | None = None,
    session_factory: Callable[[], AsyncSession] | None = None,
) -> AiErrorLog | None:
    """Catat error penggunaan provider AI ke tabel ai_error_logs tanpa mengganggu alur utama."""
    norm_provider = settings.normalize_ai_provider(provider, fallback="sumopod")
    clean_msg = sanitize_sensitive_text(error_message, max_len=500) or "Terjadi error saat memanggil layanan AI."
    clean_details = sanitize_sensitive_text(details, max_len=1500) if details else None
    clean_url = sanitize_endpoint_url(endpoint_url)
    clean_model = (model_name or "").strip()[:120] or None
    clean_op = (operation or "runtime").strip()[:64] or "runtime"
    clean_type = (error_type or "runtime_error").strip()[:64] or "runtime_error"

    entry = AiErrorLog(
        provider=norm_provider,
        operation=clean_op,
        model_name=clean_model,
        endpoint_url=clean_url,
        status_code=status_code if isinstance(status_code, int) else None,
        error_type=clean_type,
        error_message=clean_msg,
        details=clean_details,
        created_at=_utc_now(),
    )

    logger.error(
        "AI provider error [%s/%s] (%s, status=%s): %s",
        norm_provider,
        clean_op,
        clean_type,
        status_code,
        clean_msg,
    )

    try:
        if session_factory is not None:
            async with session_factory() as log_db:
                log_db.add(entry)
                await log_db.commit()
                await log_db.refresh(entry)
            return entry

        target_db = db or _ai_error_db_ctx.get()
        if target_db is not None:
            target_db.add(entry)
            await target_db.flush()
            return entry

        async with AsyncSessionLocal() as log_db:
            log_db.add(entry)
            await log_db.commit()
            await log_db.refresh(entry)
        return entry
    except Exception as exc:
        logger.warning("Gagal menyimpan AiErrorLog ke database: %s", exc)
        return None


async def list_ai_error_logs(
    db: AsyncSession,
    *,
    provider: str | None = None,
    limit: int = 50,
) -> list[dict[str, Any]]:
    """Ambil daftar log error AI terbaru, opsional difilter per provider."""
    safe_limit = max(1, min(200, int(limit)))
    stmt = select(AiErrorLog)
    if provider:
        norm = settings.normalize_ai_provider(provider, fallback=provider.strip().lower())
        stmt = stmt.where(AiErrorLog.provider == norm)
    stmt = stmt.order_by(AiErrorLog.created_at.desc(), AiErrorLog.id.desc()).limit(safe_limit)
    rows = (await db.execute(stmt)).scalars().all()
    return [serialize_ai_error_log(row) for row in rows]


async def get_ai_error_summary(db: AsyncSession) -> dict[str, dict[str, Any]]:
    """Hitung ringkasan jumlah error dan error terbaru untuk tiap provider."""
    summary: dict[str, dict[str, Any]] = {
        "sumopod": {"error_count": 0, "latest_error": None},
        "openrouter": {"error_count": 0, "latest_error": None},
    }

    counts_stmt = select(AiErrorLog.provider, func.count(AiErrorLog.id)).group_by(AiErrorLog.provider)
    for prov, cnt in (await db.execute(counts_stmt)).all():
        norm = settings.normalize_ai_provider(prov, fallback=prov)
        if norm in summary:
            summary[norm]["error_count"] += int(cnt or 0)

    for prov in ("sumopod", "openrouter"):
        if summary[prov]["error_count"] == 0:
            continue
        latest_stmt = (
            select(AiErrorLog)
            .where(AiErrorLog.provider == prov)
            .order_by(AiErrorLog.created_at.desc(), AiErrorLog.id.desc())
            .limit(1)
        )
        latest_row = (await db.execute(latest_stmt)).scalar_one_or_none()
        if latest_row is not None:
            summary[prov]["latest_error"] = serialize_ai_error_log(latest_row)

    return summary


async def clear_ai_error_logs(db: AsyncSession, *, provider: str | None = None) -> int:
    """Hapus log error AI (semua atau per provider) dan kembalikan jumlah baris terhapus."""
    stmt = delete(AiErrorLog)
    if provider:
        norm = settings.normalize_ai_provider(provider, fallback=provider.strip().lower())
        stmt = stmt.where(AiErrorLog.provider == norm)
    result = await db.execute(stmt)
    await db.flush()
    return int(result.rowcount or 0)
