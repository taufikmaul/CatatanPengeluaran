"""
app/services/google_sheet_fetch.py — Pengunduh aman workbook Google Sheets sebagai .xlsx.
"""
from __future__ import annotations

import re
from urllib.parse import urlparse

import httpx
from fastapi import HTTPException

from app.config import settings
from app.services.sheets_service import resolve_credentials_path

_SHEET_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{20,80}$")
_SHEET_URL_RE = re.compile(
    r"^https?://docs\.google\.com/spreadsheets/d/([a-zA-Z0-9_-]{20,80})(?:[/?#].*)?$"
)
_ALLOWED_REDIRECT_SUFFIXES = (
    "docs.google.com",
    "drive.google.com",
    ".googleusercontent.com",
)


def extract_google_sheet_id(raw_url_or_id: str) -> str:
    """Validasi URL atau ID Google Sheets secara ketat untuk mencegah SSRF."""
    val = (raw_url_or_id or "").strip()
    if not val:
        raise HTTPException(status_code=400, detail="Link atau ID Google Sheet wajib diisi.")

    if _SHEET_ID_RE.fullmatch(val):
        return val

    match = _SHEET_URL_RE.fullmatch(val)
    if match:
        return match.group(1)

    raise HTTPException(
        status_code=400,
        detail=(
            "Format link Google Sheet tidak valid. Gunakan link lengkap "
            "https://docs.google.com/spreadsheets/d/<ID>/..."
        ),
    )


def _is_allowed_google_host(hostname: str | None) -> bool:
    host = (hostname or "").lower().strip(".")
    if not host:
        return False
    for suffix in _ALLOWED_REDIRECT_SUFFIXES:
        if suffix.startswith("."):
            if host.endswith(suffix):
                return True
        elif host == suffix:
            return True
    return False


async def _fetch_via_service_account(sheet_id: str, max_bytes: int) -> bytes | None:
    """Unduh workbook via Google Drive API jika file service account tersedia."""
    creds_path = resolve_credentials_path(settings.google_credentials_json)
    if not creds_path.is_file():
        return None

    try:
        from google.auth.transport.requests import Request as GoogleAuthRequest
        from google.oauth2.service_account import Credentials

        creds = Credentials.from_service_account_file(
            str(creds_path),
            scopes=["https://www.googleapis.com/auth/drive.readonly"],
        )
        creds.refresh(GoogleAuthRequest())
        token = creds.token
    except Exception:
        return None

    if not token:
        return None

    drive_url = (
        f"https://www.googleapis.com/drive/v3/files/{sheet_id}/export"
        "?mimeType=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.get(
            drive_url,
            headers={"Authorization": f"Bearer {token}"},
        )
        if resp.status_code == 200 and resp.content.startswith(b"PK\x03\x04"):
            if len(resp.content) > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail="Ukuran file Google Sheet melebihi batas maksimum.",
                )
            return resp.content
    return None


async def fetch_google_sheet_as_xlsx(
    url_or_id: str,
    *,
    max_bytes: int = 20 * 1024 * 1024,
) -> tuple[str, bytes]:
    """
    Unduh Google Sheet sebagai bytes .xlsx.
    Mendukung link publik ('Anyone with the link') maupun akses Service Account.
    """
    sheet_id = extract_google_sheet_id(url_or_id)
    export_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=xlsx"

    sa_bytes = await _fetch_via_service_account(sheet_id, max_bytes)
    if sa_bytes is not None:
        return sheet_id, sa_bytes

    current_url = export_url
    async with httpx.AsyncClient(follow_redirects=False, timeout=30.0) as client:
        resp: httpx.Response | None = None
        for _ in range(5):
            parsed = urlparse(current_url)
            if parsed.scheme != "https" or not _is_allowed_google_host(parsed.hostname):
                raise HTTPException(
                    status_code=403,
                    detail=(
                        "Google Sheet bersifat privat atau belum dibagikan. "
                        "Aktifkan akses 'Siapa saja yang memiliki link (Lihat)' "
                        "atau unduh file .xlsx lalu unggah langsung."
                    ),
                )
            resp = await client.get(current_url)
            if resp.status_code in (301, 302, 303, 307, 308):
                location = resp.headers.get("location")
                if not location:
                    break
                current_url = location
                continue
            break

    if resp is None or resp.status_code in (401, 403):
        raise HTTPException(
            status_code=403,
            detail=(
                "Akses ke Google Sheet ditolak. Pastikan opsi berbagi disetel ke "
                "'Siapa saja yang memiliki link (Lihat)' atau unggah file .xlsx langsung."
            ),
        )
    if resp.status_code == 404:
        raise HTTPException(
            status_code=404,
            detail="Spreadsheet Google tidak ditemukan. Periksa kembali link Google Sheet Anda.",
        )
    if resp.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail=f"Gagal mengunduh Google Sheet (HTTP {resp.status_code}).",
        )

    content = resp.content
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail="Ukuran workbook Google Sheet terlalu besar (maksimal 20 MB).",
        )
    if not content.startswith(b"PK\x03\x04"):
        raise HTTPException(
            status_code=422,
            detail=(
                "Respons Google Sheet bukan file Excel (.xlsx) yang valid. "
                "Pastikan spreadsheet dapat diakses publik atau unggah file .xlsx langsung."
            ),
        )

    return sheet_id, content
