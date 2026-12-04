"""
app/utils/transfer_helpers.py — Shared helpers untuk parsing waktu transfer & validasi URL bukti transfer.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from fastapi import HTTPException, status

WIB_TZ = timezone(timedelta(hours=7))


def parse_transfer_datetime(
    raw: datetime | str | None,
    *,
    fallback_date: date | None = None,
) -> datetime:
    """
    Parse input waktu transfer menjadi naive datetime lokal WIB.
    - Jika None: pakai fallback_date (jam 12:00) atau datetime.now() saat ini.
    - Jika aware datetime / ISO string ber-timezone (mis. 'Z' atau '+07:00'): konversi ke WIB lalu strip tzinfo.
    - Jika date-only string ('YYYY-MM-DD'): gabungkan dengan jam saat ini (atau 12:00).
    """
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        if fallback_date is not None:
            return datetime.combine(fallback_date, time(12, 0, 0))
        return datetime.now()

    if isinstance(raw, datetime):
        if raw.tzinfo is not None:
            return raw.astimezone(WIB_TZ).replace(tzinfo=None)
        return raw

    if isinstance(raw, date):
        return datetime.combine(raw, time(12, 0, 0))

    raw_str = str(raw).strip()
    # Dukungan format YYYY-MM-DD (tanpa jam)
    if len(raw_str) == 10:
        try:
            d = date.fromisoformat(raw_str)
            now_t = datetime.now().time().replace(microsecond=0)
            return datetime.combine(d, now_t)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Format tanggal transfer tidak valid: '{raw_str}'. Gunakan YYYY-MM-DD atau ISO datetime.",
            ) from exc

    normalized = raw_str.replace(" ", "T")
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"

    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Format waktu transfer tidak valid: '{raw_str}'.",
        ) from exc

    if parsed.tzinfo is not None:
        return parsed.astimezone(WIB_TZ).replace(tzinfo=None)
    return parsed


def validate_safe_proof_url(raw_url: str | None) -> str | None:
    """Validasi URL bukti transfer agar hanya mengizinkan path internal API atau http/https."""
    if raw_url is None:
        return None
    cleaned = str(raw_url).strip()
    if not cleaned:
        return None
    low = cleaned.lower()
    if (
        low.startswith("/api/v1/transfer-proofs/")
        or low.startswith("https://")
        or low.startswith("http://")
    ):
        return cleaned
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="URL bukti transfer harus berupa tautan http(s):// atau file bukti yang diunggah.",
    )
