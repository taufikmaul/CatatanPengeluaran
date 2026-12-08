"""
app/api/config.py — REST API for System Configuration & Monitoring
"""
import json
import os
from typing import Any
from fastapi import APIRouter, Depends, Body, UploadFile, File, HTTPException, status
from pathlib import Path
from sqlalchemy import select, func, or_
from sqlalchemy.ext.asyncio import AsyncSession
from app.database.connection import get_db
from app.config import settings
from app.models.expense import Expense
from app.api.deps import require_admin_role, require_auth, validate_upload_file
from app.api.schemas import (
    AiProviderConfigTestRequest,
    SystemConfigUpdate,
    MasterDataOptionCreate,
    MasterDataOptionUpdate,
)
from app.services.master_data_service import (
    get_master_options,
    get_active_names,
    create_master_option,
    update_master_option,
    delete_master_option,
    reset_master_data_defaults,
)
from app.services.ai_config_test_service import (
    get_ai_providers_config_status,
    test_ai_provider_connection,
)
from app.services.ai_error_log_service import (
    ai_error_db_context,
    clear_ai_error_logs,
    get_ai_error_summary,
    list_ai_error_logs,
)
from app.services.ai_service import call_ai_text, get_system_prompt
from app.services.sheets_service import (
    sync_to_sheets,
    extract_spreadsheet_id,
    resolve_credentials_path,
    get_service_account_email,
)

router = APIRouter(prefix="/config", tags=["config"])

_SECRET_CONFIG_FIELDS = {
    "telegram_token",
    "sumopod_api_key",
    "ai_analysis_api_key",
    "bot_password",
    "admin_input_password",
    "purchasing_password",
    "warehouse_password",
    "staff_password",
}

ENV_MAP = {
    "telegram_token": "TELEGRAM_TOKEN",
    "dashboard_pin_chat_id": "DASHBOARD_PIN_CHAT_ID",
    "dashboard_pin_thread_id": "DASHBOARD_PIN_THREAD_ID",
    "allowed_thread_id": "ALLOWED_THREAD_ID",
    "allowed_thread_ids": "ALLOWED_THREAD_IDS",
    "tukar_cash_thread_ids": "TUKAR_CASH_THREAD_IDS",
    "ongkir_thread_ids": "ONGKIR_THREAD_IDS",
    "report_chat_id": "REPORT_CHAT_ID",
    "report_thread_id": "REPORT_THREAD_ID",
    "sumopod_api_key": "SUMOPOD_API_KEY",
    "sumopod_model": "SUMOPOD_MODEL",
    "sumopod_url": "SUMOPOD_URL",
    "ai_analysis_api_key": "AI_ANALYSIS_API_KEY",
    "ai_analysis_url": "AI_ANALYSIS_URL",
    "ai_analysis_model": "AI_ANALYSIS_MODEL",
    "ai_chat_default_provider": "AI_CHAT_DEFAULT_PROVIDER",
    "ai_chat_default_model": "AI_CHAT_DEFAULT_MODEL",
    "ai_chat_openrouter_models": "AI_CHAT_OPENROUTER_MODELS",
    "ai_chat_sumopod_models": "AI_CHAT_SUMOPOD_MODELS",
    "spreadsheet_id": "SPREADSHEET_ID",
    "bot_password": "BOT_PASSWORD",
    "admin_input_password": "ADMIN_INPUT_PASSWORD",
    "purchasing_password": "PURCHASING_PASSWORD",
    "warehouse_password": "WAREHOUSE_PASSWORD",
    "staff_password": "STAFF_PASSWORD",
    "request_belanja_chat_id": "REQUEST_BELANJA_CHAT_ID",
    "request_belanja_thread_id": "REQUEST_BELANJA_THREAD_ID",
    "produksi_chat_id": "PRODUKSI_CHAT_ID",
    "produksi_thread_ids": "PRODUKSI_THREAD_IDS",
    "produksi_reminder_enabled": "PRODUKSI_REMINDER_ENABLED",
    "produksi_reminder_hour": "PRODUKSI_REMINDER_HOUR",
    "opname_chat_id": "OPNAME_CHAT_ID",
    "opname_thread_ids": "OPNAME_THREAD_IDS",
    "opname_reminder_enabled": "OPNAME_REMINDER_ENABLED",
    "opname_reminder_hour": "OPNAME_REMINDER_HOUR",
    "webhook_url": "WEBHOOK_URL",
    "monthly_budget_limit": "MONTHLY_BUDGET_LIMIT",
    "asset_capitalization_threshold": "ASSET_CAPITALIZATION_THRESHOLD",
    "asset_default_useful_life_months": "ASSET_DEFAULT_USEFUL_LIFE_MONTHS",
}


def _update_env_file(env_dict: dict[str, str], env_file_path: str = ".env"):
    """Update atau tambah pasangan key=value di file .env."""
    lines = []
    if os.path.exists(env_file_path):
        with open(env_file_path, "r", encoding="utf-8") as f:
            lines = f.readlines()

    updated_keys = set()
    new_lines = []

    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            new_lines.append(line)
            continue

        if "=" in line:
            key, _ = line.split("=", 1)
            key = key.strip()
            if key in env_dict:
                new_lines.append(f"{key}={env_dict[key]}\n")
                updated_keys.add(key)
                continue

        new_lines.append(line)

    for key, val in env_dict.items():
        if key not in updated_keys:
            new_lines.append(f"{key}={val}\n")

    with open(env_file_path, "w", encoding="utf-8") as f:
        f.writelines(new_lines)


@router.get("", dependencies=[Depends(require_admin_role)])
async def get_system_config(
    db: AsyncSession = Depends(get_db),
):
    total_res = await db.execute(select(func.count(Expense.id)))
    total_expenses = total_res.scalar() or 0

    unsynced_res = await db.execute(
        select(func.count(Expense.id)).where(
            or_(Expense.sheets_synced == False, Expense.sheets_synced.is_(None))  # noqa: E712
        )
    )
    unsynced_count = unsynced_res.scalar() or 0

    def _mask_secret(raw_key: str | None, configured: bool) -> str:
        cleaned = (raw_key or "").strip()
        if not configured or not cleaned:
            return "Belum diatur"
        if len(cleaned) > 12:
            return f"{cleaned[:7]}...{cleaned[-4:]}"
        return "Terkonfigurasi"

    tg_token = settings.telegram_token
    tg_masked = f"{tg_token[:6]}...{tg_token[-4:]}" if len(tg_token) > 10 else "Terkonfigurasi"

    provider_status = get_ai_providers_config_status()
    ai_key = settings.sumopod_api_key or ""
    ai_masked = _mask_secret(ai_key, provider_status["sumopod"]["api_key_configured"])

    analysis_key = settings.ai_analysis_api_key or ""
    analysis_masked = _mask_secret(analysis_key, provider_status["openrouter"]["api_key_configured"])

    try:
        ai_error_summary = await get_ai_error_summary(db)
    except Exception:
        ai_error_summary = {
            "sumopod": {"error_count": 0, "latest_error": None},
            "openrouter": {"error_count": 0, "latest_error": None},
        }

    creds_p = resolve_credentials_path(settings.google_credentials_json)
    creds_exist = creds_p.is_file()
    sa_email = None
    if creds_exist:
        try:
            with open(creds_p, "r", encoding="utf-8") as f:
                creds_data = json.load(f)
                sa_email = creds_data.get("client_email")
        except Exception:
            pass

    # Master Data aktif
    try:
        active_cats = await get_active_names(db, "kategori")
        if active_cats:
            settings.valid_categories = active_cats
        pay_methods = await get_active_names(db, "metode_bayar")
        if pay_methods:
            settings.valid_payment_methods = pay_methods
        units = await get_active_names(db, "satuan")
    except Exception:
        active_cats = settings.valid_categories
        pay_methods = getattr(settings, "valid_payment_methods", ["Tunai", "Transfer", "QRIS", "Debit", "Kredit", "COD"])
        units = [
            "Pcs", "Box", "Pouch", "Kg", "Dus", "Kaleng", "Pack", "Sak",
            "Bal", "Botol", "Tray", "Liter", "Gram", "Roll", "Lembar", "Meter"
        ]

    return {
        "ok": True,
        "total_expenses": total_expenses,
        "unsynced_count": unsynced_count,
        # Display masked (write-only untuk token & password; tidak pernah kirim plaintext ke client)
        "telegram_token_masked": tg_masked,
        "telegram_token_configured": bool(tg_token and tg_token != "123456:TEST_BOT_TOKEN"),
        "ai_key_masked": ai_masked,
        "sumopod_api_key_configured": provider_status["sumopod"]["api_key_configured"],
        "sumopod_url_configured": provider_status["sumopod"]["url_configured"],
        "sumopod_model_configured": provider_status["sumopod"]["model_configured"],
        "sumopod_configured": provider_status["sumopod"]["configured"],
        "sumopod_missing_fields": provider_status["sumopod"]["missing_fields"],
        "dashboard_pin_chat_id": settings.dashboard_pin_chat_id or "",
        "dashboard_pin_thread_id": settings.dashboard_pin_thread_id,
        "allowed_thread_id": settings.allowed_thread_id,
        "allowed_thread_ids": settings.allowed_thread_ids or "",
        "tukar_cash_thread_ids": settings.tukar_cash_thread_ids or "",
        "ongkir_thread_ids": settings.ongkir_thread_ids or "",
        "report_chat_id": settings.report_chat_id or "",
        "report_thread_id": settings.report_thread_id,
        "bot_password_configured": bool(settings.bot_password),
        "admin_input_password_configured": bool(settings.admin_input_password),
        "purchasing_password_configured": bool(settings.purchasing_password),
        "warehouse_password_configured": bool(settings.warehouse_password),
        "staff_password_configured": bool(settings.staff_password),
        "request_belanja_chat_id": settings.request_belanja_chat_id or "",
        "request_belanja_thread_id": settings.request_belanja_thread_id,
        "produksi_chat_id": settings.produksi_chat_id or "",
        "produksi_thread_ids": settings.produksi_thread_ids or "",
        "produksi_reminder_enabled": bool(settings.produksi_reminder_enabled),
        "produksi_reminder_hour": int(settings.produksi_reminder_hour),
        "opname_chat_id": settings.opname_chat_id or "",
        "opname_thread_ids": settings.opname_thread_ids or "",
        "opname_reminder_enabled": bool(settings.opname_reminder_enabled),
        "opname_reminder_hour": int(settings.opname_reminder_hour),
        "webhook_url": settings.webhook_url or "",
        # AI
        "ai_provider": "Sumopod AI",
        "ai_url": settings.sumopod_url,
        "ai_model": settings.sumopod_model,
        "ai_analysis_key_masked": analysis_masked,
        "ai_analysis_api_key_configured": provider_status["openrouter"]["api_key_configured"],
        "openrouter_url_configured": provider_status["openrouter"]["url_configured"],
        "openrouter_model_configured": provider_status["openrouter"]["model_configured"],
        "openrouter_configured": provider_status["openrouter"]["configured"],
        "openrouter_missing_fields": provider_status["openrouter"]["missing_fields"],
        "ai_analysis_url": settings.ai_analysis_url,
        "ai_analysis_model": settings.ai_analysis_model,
        "ai_error_summary": ai_error_summary,
        "ai_chat_default_provider": settings.normalize_ai_provider(settings.ai_chat_default_provider),
        "ai_chat_default_model": settings.ai_chat_default_model,
        "ai_chat_openrouter_models": settings.ai_chat_openrouter_models,
        "ai_chat_sumopod_models": settings.ai_chat_sumopod_models,
        "system_prompt": get_system_prompt(),
        # Sheets
        "spreadsheet_id": settings.spreadsheet_id or "",
        "sheets_creds_path": settings.google_credentials_json,
        "sheets_creds_exists": creds_exist,
        "service_account_email": sa_email,
        "valid_categories": active_cats or settings.valid_categories,
        "payment_methods": pay_methods or ["Tunai", "Transfer", "QRIS", "Debit", "Kredit", "COD"],
        "units": units or ["Pcs", "Box", "Pouch", "Kg", "Dus", "Kaleng", "Pack", "Sak", "Bal", "Botol", "Tray", "Liter", "Gram", "Roll", "Lembar", "Meter"],
        "monthly_budget_limit": settings.monthly_budget_limit,
        "category_budgets": settings.category_budgets,
        "asset_capitalization_threshold": settings.asset_capitalization_threshold,
        "asset_default_useful_life_months": settings.asset_default_useful_life_months,
    }


@router.put("", dependencies=[Depends(require_admin_role)])
async def update_system_config(
    payload: SystemConfigUpdate,
    db: AsyncSession = Depends(get_db),
):
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        return {"ok": True, "message": "Tidak ada perubahan"}

    if "ai_chat_classai_models" in updates and "ai_chat_openrouter_models" not in updates:
        updates["ai_chat_openrouter_models"] = updates.pop("ai_chat_classai_models")

    if "ai_chat_default_provider" in updates and updates["ai_chat_default_provider"] is not None:
        raw_provider = str(updates["ai_chat_default_provider"]).strip().lower()
        if raw_provider not in ("openrouter", "classai", "sumopod"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Provider default AI Chat harus 'openrouter' atau 'sumopod'.",
            )
        updates["ai_chat_default_provider"] = settings.normalize_ai_provider(raw_provider)

    env_updates: dict[str, str] = {}
    db_updates: dict[str, Any] = {}

    if "category_budgets" in updates and updates["category_budgets"] is not None:
        clean_cat_budgets = {
            str(k): float(v)
            for k, v in updates["category_budgets"].items()
            if v is not None and float(v) > 0
        }
        json_str = json.dumps(clean_cat_budgets, ensure_ascii=False)
        env_updates["CATEGORY_BUDGETS_JSON"] = json_str
        os.environ["CATEGORY_BUDGETS_JSON"] = json_str
        settings.category_budgets_json = json_str
        db_updates["category_budgets_json"] = json_str

    from app.services.system_setting_service import (
        INT_FIELDS,
        apply_settings_to_runtime,
        save_bulk_system_settings,
    )

    for attr, val in updates.items():
        if val is not None and attr in ENV_MAP:
            str_val = ("true" if val else "false") if isinstance(val, bool) else str(val).strip()
            if attr in _SECRET_CONFIG_FIELDS and not str_val:
                continue
            env_key = ENV_MAP[attr]
            if attr == "spreadsheet_id":
                str_val = extract_spreadsheet_id(str_val)
            elif attr == "request_belanja_chat_id" and "t.me/c/" in str_val.lower():
                import re
                m = re.search(r"t\.me/c/(\d+)", str_val, re.IGNORECASE)
                if m:
                    str_val = f"-100{m.group(1)}"
            env_updates[env_key] = str_val
            db_updates[attr] = str_val

            # Update runtime settings + env dengan aturan tipe INT_FIELDS/BOOL_FIELDS yang konsisten
            apply_settings_to_runtime({attr: str_val})
            if attr in INT_FIELDS and not str_val:
                env_updates[env_key] = ""

    # Simpan ke PostgreSQL agar persisten melintasi deploy/container recreate
    if db_updates:
        try:
            await save_bulk_system_settings(db, db_updates)
        except Exception as e:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Gagal menyimpan konfigurasi ke database: {e}",
            )

    if env_updates:
        try:
            _update_env_file(env_updates)
        except Exception:
            pass

    # Jika webhook_url atau telegram_token diupdate, re-register webhook jika ada
    if "WEBHOOK_URL" in env_updates or "TELEGRAM_TOKEN" in env_updates:
        if settings.webhook_url:
            from app.bot.telegram_client import set_webhook
            try:
                await set_webhook(settings.webhook_url)
            except Exception:
                pass

    if "PRODUKSI_REMINDER_HOUR" in env_updates or "PRODUKSI_REMINDER_ENABLED" in env_updates:
        try:
            from app.scheduler.jobs import refresh_production_reminder_job
            refresh_production_reminder_job()
        except Exception:
            pass

    if "OPNAME_REMINDER_HOUR" in env_updates or "OPNAME_REMINDER_ENABLED" in env_updates:
        try:
            from app.scheduler.jobs import refresh_opname_reminder_job
            refresh_opname_reminder_job()
        except Exception:
            pass

    return {
        "ok": True,
        "message": "Konfigurasi sistem berhasil disimpan ke database dan diperbarui!",
    }


@router.post("/upload-credentials", dependencies=[Depends(require_admin_role)])
async def upload_google_credentials(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    """Unggah file Google Service Account JSON (credentials.json) untuk Google Sheets sync."""
    try:
        content = await file.read()
        validate_upload_file(content, file.filename, allowed_extensions=(".json",))
        creds_data = json.loads(content.decode("utf-8"))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Gagal membaca atau mem-parse file JSON: {str(e)}",
        )

    client_email = creds_data.get("client_email")
    if not client_email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="File JSON bukan Service Account Key Google yang valid (tidak ditemukan field 'client_email').",
        )

    project_root = Path(__file__).resolve().parent.parent.parent
    save_path = str(project_root / "credentials.json")
    try:
        with open(save_path, "wb") as f:
            f.write(content)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Gagal menyimpan file ke disk: {str(e)}",
        )

    # Update config & env & database
    _update_env_file({"GOOGLE_CREDENTIALS_JSON": save_path})
    settings.google_credentials_json = save_path
    os.environ["GOOGLE_CREDENTIALS_JSON"] = save_path
    try:
        from app.services.system_setting_service import save_bulk_system_settings
        await save_bulk_system_settings(db, {"google_credentials_json": save_path})
    except Exception:
        await db.rollback()

    return {
        "ok": True,
        "message": "File Google Service Account berhasil diunggah & disimpan!",
        "service_account_email": client_email,
        "project_id": creds_data.get("project_id", "-"),
    }


@router.post("/test-ai", dependencies=[Depends(require_admin_role)])
async def api_test_ai(
    text: str = Body(..., embed=True),
    db: AsyncSession = Depends(get_db),
):
    with ai_error_db_context(db):
        result = await call_ai_text(text.strip())
    return {"ok": not result.get("error"), "result": result}


@router.post("/test-ai-provider", dependencies=[Depends(require_admin_role)])
async def api_test_ai_provider(
    payload: AiProviderConfigTestRequest,
    db: AsyncSession = Depends(get_db),
):
    """Uji konfigurasi dan koneksi langsung ke provider AI (Sumopod / OpenRouter)."""
    try:
        return await test_ai_provider_connection(
            provider=payload.provider,
            api_key=payload.api_key,
            url=payload.url,
            model=payload.model,
            db=db,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


def _validate_ai_provider_filter(provider: str | None) -> str | None:
    clean_provider = (provider or "").strip().lower() or None
    if clean_provider and clean_provider not in ("sumopod", "openrouter", "classai"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Filter provider harus 'sumopod' atau 'openrouter'.",
        )
    return clean_provider


@router.get("/ai-errors", dependencies=[Depends(require_admin_role)])
async def api_list_ai_errors(
    provider: str | None = None,
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
):
    """Ambil log error penggunaan provider AI (Hermes AI & Sumopod serta OpenRouter)."""
    clean_provider = _validate_ai_provider_filter(provider)
    logs = await list_ai_error_logs(db, provider=clean_provider, limit=limit)
    summary = await get_ai_error_summary(db)
    return {"ok": True, "summary": summary, "logs": logs}


@router.delete("/ai-errors", dependencies=[Depends(require_admin_role)])
async def api_clear_ai_errors(
    provider: str | None = None,
    db: AsyncSession = Depends(get_db),
):
    """Hapus log error penggunaan AI (semua atau per provider)."""
    clean_provider = _validate_ai_provider_filter(provider)
    deleted_count = await clear_ai_error_logs(db, provider=clean_provider)
    return {
        "ok": True,
        "deleted_count": deleted_count,
        "message": f"{deleted_count} log error AI berhasil dibersihkan.",
    }


@router.post("/sync-sheets", dependencies=[Depends(require_admin_role)])
async def api_trigger_sheets_sync(
    db: AsyncSession = Depends(get_db),
):
    try:
        synced_count = await sync_to_sheets(db, raise_on_error=True)
        return {
            "ok": True,
            "synced_count": synced_count,
            "message": (
                f"Berhasil menyinkronkan {synced_count} baris data ke Google Sheets."
                if synced_count > 0
                else "Tidak ada data baru yang perlu disinkronkan ke Google Sheets."
            ),
        }
    except Exception as e:
        err_msg = str(e).strip()
        if not err_msg:
            creds_path = resolve_credentials_path(settings.google_credentials_json)
            sa_email = get_service_account_email(creds_path)
            email_hint = f" '{sa_email}'" if sa_email else ""
            if isinstance(e, PermissionError):
                err_msg = (
                    f"Akses Google Sheets ditolak (403 Forbidden). Pastikan spreadsheet telah dibagikan (Share) "
                    f"ke email Service Account{email_hint} dengan hak akses Editor."
                )
            elif isinstance(e, FileNotFoundError):
                clean_sheet_id = extract_spreadsheet_id(settings.spreadsheet_id)
                err_msg = (
                    f"Spreadsheet dengan ID '{clean_sheet_id}' tidak ditemukan (404 Not Found). "
                    "Periksa kembali Spreadsheet ID Anda dan pastikan Service Account memiliki akses."
                )
            else:
                err_msg = (
                    f"Gagal menyinkronkan data ke Google Sheets ({type(e).__name__}). "
                    f"Pastikan spreadsheet dibagikan ke Service Account{email_hint} sebagai Editor."
                )

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=err_msg,
        )


@router.post("/sync-telegram-users", dependencies=[Depends(require_admin_role)])
async def api_trigger_telegram_users_sync(
    db: AsyncSession = Depends(get_db),
):
    """Sinkronisasi penginput transaksi dari tautan pesan Telegram."""
    from app.services.telegram_sync_service import sync_telegram_users_from_links

    res = await sync_telegram_users_from_links(db)
    if not res.get("ok"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=res.get("error", "Gagal menyinkronkan user dari Telegram."),
        )
    return res


# ──────────────────────────────────────────────
# Master Data (Metode Bayar, Kategori, Satuan)
# ──────────────────────────────────────────────

@router.get("/master-data", dependencies=[Depends(require_auth)])
async def api_get_master_data(
    type: str | None = None,
    active_only: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """Ambil daftar opsi master data sistem (kategori, metode_bayar, satuan)."""
    items = await get_master_options(db, opt_type=type, active_only=active_only)
    return {"ok": True, "items": items}


@router.post("/master-data", dependencies=[Depends(require_admin_role)])
async def api_create_master_data(
    payload: MasterDataOptionCreate,
    db: AsyncSession = Depends(get_db),
):
    """Tambah opsi baru ke master data."""
    item = await create_master_option(
        db,
        opt_type=payload.type,
        name=payload.name,
        description=payload.description,
        sort_order=payload.sort_order,
        is_default=payload.is_default,
        account_code=payload.account_code,
        account_name=payload.account_name,
        account_group=payload.account_group,
        report_type=payload.report_type,
    )
    return {
        "ok": True,
        "item": item,
        "message": f"Opsi '{item['name']}' berhasil ditambahkan ke master {item['type']}.",
    }


@router.put("/master-data/{item_id}", dependencies=[Depends(require_admin_role)])
async def api_update_master_data(
    item_id: int,
    payload: MasterDataOptionUpdate,
    db: AsyncSession = Depends(get_db),
):
    """Perbarui opsi master data (nama, deskripsi, urutan, aktif/nonaktif, default, kode akun)."""
    item = await update_master_option(
        db,
        item_id=item_id,
        name=payload.name,
        description=payload.description,
        sort_order=payload.sort_order,
        is_active=payload.is_active,
        is_default=payload.is_default,
        account_code=payload.account_code,
        account_name=payload.account_name,
        account_group=payload.account_group,
        report_type=payload.report_type,
    )
    return {
        "ok": True,
        "item": item,
        "message": f"Opsi '{item['name']}' berhasil diperbarui.",
    }


@router.delete("/master-data/{item_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_master_data(
    item_id: int,
    force: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """Hapus opsi master data. Menolak jika masih dipakai dalam transaksi (kecuali force=True)."""
    res = await delete_master_option(db, item_id=item_id, force=force)
    return res


@router.post("/master-data/reset-defaults", dependencies=[Depends(require_admin_role)])
async def api_reset_master_data_defaults(
    type: str | None = Body(None, embed=True),
    db: AsyncSession = Depends(get_db),
):
    """Pulihkan opsi-opsi default yang terhapus atau belum ada."""
    res = await reset_master_data_defaults(db, opt_type=type)
    return res

