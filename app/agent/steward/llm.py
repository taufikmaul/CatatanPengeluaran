"""
app/agent/steward/llm.py — Helper ringan pemanggilan LLM JSON untuk steward agents,
memakai ulang konfigurasi Sumopod dari app.config dan error log dari ai_error_log_service.
"""
import json
import re
from typing import Any
import httpx
from app.config import settings
from app.services.ai_error_log_service import record_ai_error


async def call_steward_llm_json(
    messages: list[dict[str, str]],
    operation: str = "master_item_steward",
    timeout: int = 60,
) -> dict[str, Any]:
    """
    Memanggil LLM menggunakan konfigurasi Sumopod yang sama dengan ai_service.py,
    tetapi mengembalikan JSON terstruktur mentah tanpa post-processing struk belanja.
    """
    if not settings.sumopod_api_key or not settings.sumopod_url:
        return {"error": "Konfigurasi Sumopod API key/URL belum tersedia."}

    payload = {
        "model": settings.sumopod_model,
        "messages": messages,
        "temperature": 0.1,
    }
    headers = {
        "Authorization": f"Bearer {settings.sumopod_api_key}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            res = await client.post(settings.sumopod_url, json=payload, headers=headers)

        if res.status_code >= 400:
            raw_text = res.text or ""
            err_msg = f"HTTP {res.status_code}: {raw_text[:300]}"
            try:
                await record_ai_error(
                    provider="sumopod",
                    operation=operation,
                    error_type="http_error",
                    error_message=err_msg,
                    model_name=settings.sumopod_model,
                    endpoint_url=settings.sumopod_url,
                    status_code=res.status_code,
                    details=raw_text,
                )
            except Exception:
                pass
            return {"error": err_msg}

        data = res.json()
        if isinstance(data, dict) and data.get("error"):
            err_msg = str(data["error"])
            return {"error": err_msg}

        content = data["choices"][0]["message"]["content"]
        if not isinstance(content, str):
            return {"error": "Respons LLM bukan teks JSON yang valid."}

        match = re.search(r"\{[\s\S]*\}", content)
        parsed = json.loads(match.group(0) if match else content)
        if not isinstance(parsed, dict):
            return {"error": "Format JSON LLM harus berupa object."}
        return parsed
    except Exception as exc:
        err_msg = f"Steward LLM error ({operation}): {exc}"
        try:
            await record_ai_error(
                provider="sumopod",
                operation=operation,
                error_type="exception",
                error_message=err_msg,
                model_name=settings.sumopod_model,
                endpoint_url=settings.sumopod_url,
                details=str(exc),
            )
        except Exception:
            pass
        return {"error": err_msg}
