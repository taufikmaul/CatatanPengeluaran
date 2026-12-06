"""
app/services/ai_config_test_service.py — Pengujian koneksi & status konfigurasi provider AI.
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
import time
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.services.ai_error_log_service import (
    PROVIDER_LABELS,
    record_ai_error,
    sanitize_endpoint_url,
    sanitize_sensitive_text,
)


def create_test_http_client() -> httpx.AsyncClient:
    """Factory httpx.AsyncClient untuk uji koneksi konfigurasi AI."""
    return httpx.AsyncClient(timeout=httpx.Timeout(20.0, connect=10.0))


def _utc_iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _extract_upstream_error_message(raw_body: str, parsed_json: Any = None) -> str:
    if isinstance(parsed_json, dict):
        err = parsed_json.get("error")
        if isinstance(err, dict):
            msg = err.get("message") or err.get("code") or json.dumps(err, ensure_ascii=False)
            return str(msg)
        if err:
            return str(err)
        if parsed_json.get("message"):
            return str(parsed_json["message"])
    return (raw_body or "").strip()


def _build_error_hint(error_type: str, status_code: int | None, provider_label: str) -> str:
    if error_type == "config_error":
        return f"Lengkapi API Key, Endpoint URL, dan Model untuk {provider_label} lalu uji kembali."
    if status_code in (401, 403):
        return f"Periksa kembali API Key {provider_label}. Kemungkinan key salah, dicabut, atau belum aktif."
    if status_code == 402:
        return f"Saldo atau kredit akun {provider_label} tidak mencukupi. Periksa billing provider."
    if status_code == 404:
        return "Endpoint URL atau nama model tidak ditemukan. Pastikan URL dan ID model sesuai."
    if status_code == 429:
        return f"Batas permintaan (rate limit) {provider_label} tercapai. Tunggu sebentar lalu coba lagi."
    if status_code is not None and status_code >= 500:
        return f"Server {provider_label} sedang bermasalah (HTTP {status_code}). Coba lagi beberapa saat."
    if error_type == "timeout":
        return "Permintaan melewati batas waktu 20 detik. Coba model lebih cepat atau periksa koneksi server."
    if error_type == "network_error":
        return "Server tidak dapat menjangkau Endpoint URL. Periksa URL dan konektivitas jaringan."
    if error_type == "invalid_response":
        return "Respons server bukan format OpenAI chat completions yang valid. Periksa Endpoint URL."
    return f"Periksa log error dan konfigurasi {provider_label} sebelum digunakan di produksi."


def get_ai_providers_config_status() -> dict[str, dict[str, Any]]:
    """Bangun status kelengkapan konfigurasi untuk Sumopod dan OpenRouter."""
    sumopod_key_ok = settings._is_api_key_configured(settings.sumopod_api_key)
    sumopod_url = (settings.sumopod_url or "").strip()
    sumopod_model = (settings.sumopod_model or "").strip()
    sumopod_url_ok = sumopod_url.startswith(("http://", "https://"))
    sumopod_model_ok = bool(sumopod_model)

    openrouter_key_ok = settings._is_api_key_configured(settings.ai_analysis_api_key)
    openrouter_url = (settings.ai_analysis_url or "").strip()
    openrouter_model = (settings.ai_analysis_model or "").strip()
    openrouter_url_ok = openrouter_url.startswith(("http://", "https://"))
    openrouter_model_ok = bool(openrouter_model)

    def _missing_items(key_ok: bool, url_ok: bool, model_ok: bool) -> list[str]:
        missing: list[str] = []
        if not key_ok:
            missing.append("API Key")
        if not url_ok:
            missing.append("Endpoint URL")
        if not model_ok:
            missing.append("Model")
        return missing

    sumopod_missing = _missing_items(sumopod_key_ok, sumopod_url_ok, sumopod_model_ok)
    openrouter_missing = _missing_items(openrouter_key_ok, openrouter_url_ok, openrouter_model_ok)

    return {
        "sumopod": {
            "configured": len(sumopod_missing) == 0,
            "api_key_configured": sumopod_key_ok,
            "url_configured": sumopod_url_ok,
            "model_configured": sumopod_model_ok,
            "missing_fields": sumopod_missing,
        },
        "openrouter": {
            "configured": len(openrouter_missing) == 0,
            "api_key_configured": openrouter_key_ok,
            "url_configured": openrouter_url_ok,
            "model_configured": openrouter_model_ok,
            "missing_fields": openrouter_missing,
        },
    }


async def test_ai_provider_connection(
    *,
    provider: str,
    api_key: str | None = None,
    url: str | None = None,
    model: str | None = None,
    db: AsyncSession | None = None,
) -> dict[str, Any]:
    """
    Uji koneksi langsung ke endpoint chat completions OpenRouter atau Sumopod.
    Jika api_key/url/model kosong, memakai nilai tersimpan di settings.
    """
    raw_provider = (provider or "").strip().lower()
    if raw_provider not in ("sumopod", "openrouter", "classai"):
        raise ValueError("Provider harus 'sumopod' atau 'openrouter'.")

    norm_provider = settings.normalize_ai_provider(raw_provider)
    provider_label = PROVIDER_LABELS[norm_provider]

    if norm_provider == "sumopod":
        resolved_key = (api_key or "").strip() or (settings.sumopod_api_key or "").strip()
        resolved_url = (url or "").strip() or (settings.sumopod_url or "").strip()
        resolved_model = (model or "").strip() or (settings.sumopod_model or "").strip()
    else:
        resolved_key = (api_key or "").strip() or (settings.ai_analysis_api_key or "").strip()
        resolved_url = (url or "").strip() or (settings.ai_analysis_url or "").strip()
        resolved_model = (model or "").strip() or (settings.ai_analysis_model or "").strip()

    tested_at = _utc_iso_now()
    safe_url = sanitize_endpoint_url(resolved_url) or ""

    def _error_result(
        *,
        error_type: str,
        message: str,
        status_code: int | None = None,
        latency_ms: int | None = None,
        error_detail: str | None = None,
    ) -> dict[str, Any]:
        hint = _build_error_hint(error_type, status_code, provider_label)
        return {
            "ok": False,
            "status": "error",
            "summary": message,
            "provider": norm_provider,
            "provider_label": provider_label,
            "model": resolved_model,
            "url": safe_url,
            "status_code": status_code,
            "latency_ms": latency_ms,
            "reply_preview": None,
            "error_type": error_type,
            "error_detail": sanitize_sensitive_text(error_detail, max_len=500) if error_detail else None,
            "hint": hint,
            "tested_at": tested_at,
            "message": message,
        }

    if not settings._is_api_key_configured(resolved_key):
        return _error_result(
            error_type="config_error",
            message=f"API key {provider_label} belum diatur atau masih memakai nilai placeholder.",
        )

    if not resolved_url.startswith(("http://", "https://")):
        return _error_result(
            error_type="config_error",
            message=f"Endpoint URL {provider_label} tidak valid (harus diawali http:// atau https://).",
        )

    if not resolved_model:
        return _error_result(
            error_type="config_error",
            message=f"Nama model {provider_label} belum diisi.",
        )

    payload = {
        "model": resolved_model,
        "messages": [{"role": "user", "content": "Balas singkat: OK"}],
        "max_tokens": 32,
        "temperature": 0,
    }
    headers = settings.build_ai_headers(resolved_key, resolved_url)

    started = time.perf_counter()
    try:
        async with create_test_http_client() as client:
            resp = await client.post(resolved_url, json=payload, headers=headers)
        latency_ms = int((time.perf_counter() - started) * 1000)

        raw_text = getattr(resp, "text", "") or ""
        parsed_json: Any = None
        try:
            parsed_json = resp.json()
        except Exception:
            parsed_json = None

        status_code = resp.status_code if isinstance(getattr(resp, "status_code", None), int) else 200
        if status_code >= 400:
            upstream_msg = _extract_upstream_error_message(raw_text, parsed_json)
            msg = f"Uji koneksi {provider_label} gagal (HTTP {status_code})"
            if upstream_msg:
                msg = f"{msg}: {sanitize_sensitive_text(upstream_msg, max_len=240)}"
            await record_ai_error(
                provider=norm_provider,
                operation="config_test",
                error_type="http_error",
                status_code=status_code,
                model_name=resolved_model,
                endpoint_url=resolved_url,
                error_message=msg,
                details=raw_text or upstream_msg,
                db=db,
            )
            return _error_result(
                error_type="http_error",
                status_code=status_code,
                latency_ms=latency_ms,
                message=msg,
                error_detail=upstream_msg or raw_text,
            )

        if not isinstance(parsed_json, dict):
            msg = f"Respons {provider_label} bukan JSON valid."
            await record_ai_error(
                provider=norm_provider,
                operation="config_test",
                error_type="invalid_response",
                status_code=status_code,
                model_name=resolved_model,
                endpoint_url=resolved_url,
                error_message=msg,
                details=raw_text,
                db=db,
            )
            return _error_result(
                error_type="invalid_response",
                status_code=status_code,
                latency_ms=latency_ms,
                message=msg,
                error_detail=raw_text,
            )

        if "error" in parsed_json and parsed_json["error"]:
            upstream_msg = _extract_upstream_error_message(raw_text, parsed_json)
            msg = f"{provider_label} mengembalikan error: {sanitize_sensitive_text(upstream_msg, max_len=240)}"
            await record_ai_error(
                provider=norm_provider,
                operation="config_test",
                error_type="upstream_error",
                status_code=status_code,
                model_name=resolved_model,
                endpoint_url=resolved_url,
                error_message=msg,
                details=raw_text,
                db=db,
            )
            return _error_result(
                error_type="upstream_error",
                status_code=status_code,
                latency_ms=latency_ms,
                message=msg,
                error_detail=upstream_msg,
            )

        choices = parsed_json.get("choices")
        if not isinstance(choices, list) or not choices:
            msg = f"Respons {provider_label} tidak memiliki daftar choices."
            await record_ai_error(
                provider=norm_provider,
                operation="config_test",
                error_type="invalid_response",
                status_code=status_code,
                model_name=resolved_model,
                endpoint_url=resolved_url,
                error_message=msg,
                details=raw_text,
                db=db,
            )
            return _error_result(
                error_type="invalid_response",
                status_code=status_code,
                latency_ms=latency_ms,
                message=msg,
                error_detail=raw_text,
            )

        first_msg = (choices[0] or {}).get("message") or {}
        reply_raw = (
            first_msg.get("content")
            or first_msg.get("reasoning_content")
            or (choices[0] or {}).get("text")
            or "OK"
        )
        reply_preview = sanitize_sensitive_text(str(reply_raw), max_len=160) or "OK"
        success_msg = (
            f"Koneksi {provider_label} berhasil ({latency_ms} ms) dengan model {resolved_model}."
        )
        return {
            "ok": True,
            "status": "success",
            "summary": success_msg,
            "provider": norm_provider,
            "provider_label": provider_label,
            "model": resolved_model,
            "url": safe_url,
            "status_code": status_code,
            "latency_ms": latency_ms,
            "reply_preview": reply_preview,
            "error_type": None,
            "error_detail": None,
            "hint": None,
            "tested_at": tested_at,
            "message": success_msg,
        }

    except httpx.TimeoutException as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        msg = f"Koneksi ke {provider_label} timeout setelah {latency_ms} ms."
        await record_ai_error(
            provider=norm_provider,
            operation="config_test",
            error_type="timeout",
            model_name=resolved_model,
            endpoint_url=resolved_url,
            error_message=msg,
            details=str(exc),
            db=db,
        )
        return _error_result(
            error_type="timeout",
            latency_ms=latency_ms,
            message=msg,
            error_detail=str(exc),
        )
    except httpx.HTTPError as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        msg = f"Gagal terhubung ke {provider_label}: {sanitize_sensitive_text(str(exc), max_len=240)}"
        await record_ai_error(
            provider=norm_provider,
            operation="config_test",
            error_type="network_error",
            model_name=resolved_model,
            endpoint_url=resolved_url,
            error_message=msg,
            details=str(exc),
            db=db,
        )
        return _error_result(
            error_type="network_error",
            latency_ms=latency_ms,
            message=msg,
            error_detail=str(exc),
        )
    except Exception as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        msg = f"Error saat menguji {provider_label} ({type(exc).__name__}): {sanitize_sensitive_text(str(exc), max_len=200)}"
        await record_ai_error(
            provider=norm_provider,
            operation="config_test",
            error_type="runtime_error",
            model_name=resolved_model,
            endpoint_url=resolved_url,
            error_message=msg,
            details=str(exc),
            db=db,
        )
        return _error_result(
            error_type="runtime_error",
            latency_ms=latency_ms,
            message=msg,
            error_detail=str(exc),
        )
