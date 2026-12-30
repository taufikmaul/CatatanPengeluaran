"""
app/config.py — Centralized settings menggunakan pydantic-settings
Semua env vars dibaca dari .env file
"""
from functools import lru_cache
from typing import Any

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        populate_by_name=True,
        extra="ignore",
    )

    # Telegram
    telegram_token: str = Field(..., validation_alias="TELEGRAM_TOKEN")
    telegram_bot_username: str = Field("", validation_alias="TELEGRAM_BOT_USERNAME")
    telegram_webhook_secret: str = Field("", validation_alias="TELEGRAM_WEBHOOK_SECRET")
    require_staff_telegram_link: bool = Field(True, validation_alias="REQUIRE_STAFF_TELEGRAM_LINK")
    bot_password: str = Field("12345", validation_alias="BOT_PASSWORD")
    allowed_thread_id: int = Field(7, validation_alias="ALLOWED_THREAD_ID")
    allowed_thread_ids: str = Field("", validation_alias="ALLOWED_THREAD_IDS")  # e.g. "7, 12, 15"
    tukar_cash_thread_ids: str = Field("", validation_alias="TUKAR_CASH_THREAD_IDS")  # Topic khusus Tukar Cash
    ongkir_thread_ids: str = Field("", validation_alias="ONGKIR_THREAD_IDS")  # Topic khusus Ongkir & Kurir

    # Database
    database_url: str = Field(..., validation_alias="DATABASE_URL")

    # AI - Sumopod
    sumopod_api_key: str = Field(..., validation_alias="SUMOPOD_API_KEY")
    sumopod_url: str = Field("https://ai.sumopod.com/v1/chat/completions", validation_alias="SUMOPOD_URL")
    sumopod_model: str = Field("seed-2-0-mini", validation_alias="SUMOPOD_MODEL")

    # AI - Financial Analysis (OpenRouter / Custom OpenAI-Compatible Router)
    ai_analysis_api_key: str = Field(
        "",
        validation_alias=AliasChoices("OPENROUTER_API_KEY", "AI_ANALYSIS_API_KEY"),
    )
    ai_analysis_url: str = Field(
        "https://openrouter.ai/api/v1/chat/completions",
        validation_alias=AliasChoices("OPENROUTER_URL", "AI_ANALYSIS_URL"),
    )
    ai_analysis_model: str = Field(
        "openai/gpt-4o-mini",
        validation_alias=AliasChoices("OPENROUTER_MODEL", "AI_ANALYSIS_MODEL"),
    )

    # AI - Financial Chatbot (Multi-provider: OpenRouter & Sumopod)
    ai_chat_default_provider: str = Field("openrouter", validation_alias="AI_CHAT_DEFAULT_PROVIDER")
    ai_chat_default_model: str = Field("", validation_alias="AI_CHAT_DEFAULT_MODEL")
    ai_chat_openrouter_models: str = Field(
        "openai/gpt-4o-mini,google/gemini-2.5-flash,anthropic/claude-3.5-sonnet,deepseek/deepseek-chat-v3-0324",
        validation_alias=AliasChoices("AI_CHAT_OPENROUTER_MODELS", "AI_CHAT_CLASSAI_MODELS"),
    )
    ai_chat_sumopod_models: str = Field(
        "seed-2-0-mini,gpt-4o-mini,gpt-4o,claude-3-5-sonnet",
        validation_alias="AI_CHAT_SUMOPOD_MODELS",
    )

    # Google Sheets (optional)
    spreadsheet_id: str = Field("", validation_alias="SPREADSHEET_ID")
    google_credentials_json: str = Field("credentials.json", validation_alias="GOOGLE_CREDENTIALS_JSON")

    # App
    app_host: str = Field("0.0.0.0", validation_alias="APP_HOST")
    app_port: int = Field(8000, validation_alias="APP_PORT")
    webhook_url: str = Field("", validation_alias="WEBHOOK_URL")
    # URL publik dashboard, dipakai untuk tombol/link di balasan Telegram.
    # Kosongkan untuk menurunkan otomatis dari WEBHOOK_URL (buang suffix /webhook).
    dashboard_url: str = Field("", validation_alias="DASHBOARD_URL")
    secret_key: str = Field("change_me", validation_alias="SECRET_KEY")
    auth_secret: str = Field("change-me-use-a-long-random-string-min-32-chars", validation_alias="AUTH_SECRET")
    # Skema database dikelola Alembic. Set AUTO_CREATE_TABLES=true hanya untuk
    # development cepat / SQLite lokal; jangan diaktifkan di produksi.
    auto_create_tables: bool = Field(False, validation_alias="AUTO_CREATE_TABLES")
    enable_api_docs: bool = Field(False, validation_alias="ENABLE_API_DOCS")
    trusted_proxy_headers: bool = Field(False, validation_alias="TRUSTED_PROXY_HEADERS")
    max_upload_bytes: int = Field(10 * 1024 * 1024, validation_alias="MAX_UPLOAD_BYTES")
    cookie_samesite: str = Field("lax", validation_alias="COOKIE_SAMESITE")
    webauthn_rp_id: str = Field("", validation_alias="WEBAUTHN_RP_ID")
    webauthn_rp_name: str = Field("Catatan Kerja", validation_alias="WEBAUTHN_RP_NAME")
    webauthn_allowed_origins: str = Field("", validation_alias="WEBAUTHN_ALLOWED_ORIGINS")

    # Scheduler & Budget
    auto_report_time: str = Field("08:00", validation_alias="AUTO_REPORT_TIME")
    report_chat_id: str = Field("", validation_alias="REPORT_CHAT_ID")
    report_thread_id: int = Field(7, validation_alias="REPORT_THREAD_ID")
    high_value_alert_threshold: float = Field(500000.0, validation_alias="HIGH_VALUE_ALERT_THRESHOLD")
    monthly_budget_limit: int = Field(0, validation_alias="MONTHLY_BUDGET_LIMIT")
    category_budgets_json: str = Field("{}", validation_alias="CATEGORY_BUDGETS_JSON")
    asset_capitalization_threshold: int = Field(500000, validation_alias="ASSET_CAPITALIZATION_THRESHOLD")
    asset_default_useful_life_months: int = Field(48, validation_alias="ASSET_DEFAULT_USEFUL_LIFE_MONTHS")

    @property
    def category_budgets(self) -> dict[str, float]:
        """Parse anggaran per kategori dari JSON string."""
        import json
        try:
            raw = json.loads(self.category_budgets_json or "{}")
            if isinstance(raw, dict):
                return {
                    str(k): float(v)
                    for k, v in raw.items()
                    if v is not None and float(v) > 0
                }
        except Exception:
            pass
        return {}

    # Dashboard PIN & Security
    dashboard_pin_chat_id: str = Field("", validation_alias="DASHBOARD_PIN_CHAT_ID")
    dashboard_pin_thread_id: int | None = Field(None, validation_alias="DASHBOARD_PIN_THREAD_ID")
    dashboard_session_expire_hours: int = Field(24, validation_alias="DASHBOARD_SESSION_EXPIRE_HOURS")
    dashboard_pin_expire_seconds: int = Field(300, validation_alias="DASHBOARD_PIN_EXPIRE_SECONDS")
    dashboard_pin_cooldown_seconds: int = Field(30, validation_alias="DASHBOARD_PIN_COOLDOWN_SECONDS")
    dashboard_pin_max_attempts: int = Field(3, validation_alias="DASHBOARD_PIN_MAX_ATTEMPTS")
    dashboard_lockout_attempts: int = Field(5, validation_alias="DASHBOARD_LOCKOUT_ATTEMPTS")
    dashboard_lockout_minutes: int = Field(15, validation_alias="DASHBOARD_LOCKOUT_MINUTES")
    admin_input_password: str = Field("input123", validation_alias="ADMIN_INPUT_PASSWORD")
    purchasing_password: str = Field("purchasing123", validation_alias="PURCHASING_PASSWORD")
    warehouse_password: str = Field("gudang123", validation_alias="WAREHOUSE_PASSWORD")
    staff_password: str = Field("staf123", validation_alias="STAFF_PASSWORD")

    # Notifikasi Request Belanja
    request_belanja_chat_id: str | None = Field(None, validation_alias="REQUEST_BELANJA_CHAT_ID")
    request_belanja_thread_id: int | None = Field(None, validation_alias="REQUEST_BELANJA_THREAD_ID")

    # Topik & Pengingat Harian Catatan Produksi
    produksi_chat_id: str = Field("", validation_alias="PRODUKSI_CHAT_ID")
    produksi_thread_ids: str = Field("", validation_alias="PRODUKSI_THREAD_IDS")
    produksi_reminder_enabled: bool = Field(False, validation_alias="PRODUKSI_REMINDER_ENABLED")
    produksi_reminder_hour: int = Field(19, validation_alias="PRODUKSI_REMINDER_HOUR")

    # Topik & Pengingat Harian Opname Etalase
    opname_chat_id: str = Field("", validation_alias="OPNAME_CHAT_ID")
    opname_thread_ids: str = Field("", validation_alias="OPNAME_THREAD_IDS")
    opname_reminder_enabled: bool = Field(False, validation_alias="OPNAME_REMINDER_ENABLED")
    opname_reminder_hour: int = Field(21, validation_alias="OPNAME_REMINDER_HOUR")

    # Admin Telegram (boleh menandai reimburse "Sudah Diganti").
    # Daftar Telegram user ID dipisah koma. Jika kosong, fallback ke DASHBOARD_PIN_CHAT_ID.
    admin_telegram_ids: str = Field("", validation_alias="ADMIN_TELEGRAM_IDS")

    def get_allowed_thread_ids(self) -> set[int]:
        """Ambil kumpulan thread/topic ID yang diizinkan untuk pencatatan bot di grup toko."""
        ids: set[int] = set()
        if self.allowed_thread_id is not None:
            try:
                ids.add(int(self.allowed_thread_id))
            except (ValueError, TypeError):
                pass
        if self.allowed_thread_ids:
            for part in str(self.allowed_thread_ids).split(","):
                part = part.strip()
                if part.isdigit():
                    ids.add(int(part))
        for extra in (
            self.tukar_cash_thread_ids,
            self.ongkir_thread_ids,
            self.produksi_thread_ids,
            self.opname_thread_ids,
        ):
            if extra:
                for part in str(extra).split(","):
                    part = part.strip()
                    if part.isdigit():
                        ids.add(int(part))
        return ids

    def is_request_belanja_thread(
        self, chat_id: int | str | None, thread_id: int | None
    ) -> bool:
        """Cek apakah pesan berasal dari Topic Khusus Request Belanja (khusus feed aktivitas, bukan pencatatan)."""
        if thread_id is None or self.request_belanja_thread_id in (None, ""):
            return False
        try:
            if int(thread_id) != int(self.request_belanja_thread_id):
                return False
        except (ValueError, TypeError):
            return False
        raw_chat = (str(self.request_belanja_chat_id or "")).strip()
        if raw_chat:
            allowed_chats = {
                p.strip()
                for p in raw_chat.split(",")
                if p.strip()
            }
            if allowed_chats and chat_id is not None and str(chat_id).strip() not in allowed_chats:
                return False
        return True

    def is_thread_allowed(self, thread_id: int | None) -> bool:
        """Cek apakah topic thread ID diizinkan (atau True jika grup tanpa topic forum)."""
        allowed = self.get_allowed_thread_ids()
        if not allowed:
            return True
        if thread_id is None:
            return True
        return thread_id in allowed

    def get_thread_topic_type(self, thread_id: int | None) -> str | None:
        """Deteksi tipe konteks topic (tukar_cash / ongkir / produksi / None)."""
        if thread_id is None:
            return None
        tukar_cash_ids = {int(p.strip()) for p in str(self.tukar_cash_thread_ids).split(",") if p.strip().isdigit()}
        if thread_id in tukar_cash_ids:
            return "tukar_cash"
        ongkir_ids = {int(p.strip()) for p in str(self.ongkir_thread_ids).split(",") if p.strip().isdigit()}
        if thread_id in ongkir_ids:
            return "ongkir"
        produksi_ids = {int(p.strip()) for p in str(self.produksi_thread_ids).split(",") if p.strip().isdigit()}
        if thread_id in produksi_ids:
            return "produksi"
        return None

    def get_produksi_target_chat_and_thread(self) -> tuple[int | None, int | None]:
        """Ambil target chat_id dan thread_id untuk pengingat harian catatan produksi."""
        raw_chat = self.produksi_chat_id or self.report_chat_id or self.dashboard_pin_chat_id
        if not raw_chat:
            return None, None
        first_chat = str(raw_chat).split(",")[0].strip()
        try:
            chat_id = int(first_chat)
        except ValueError:
            return None, None
        thread_ids = [int(p.strip()) for p in str(self.produksi_thread_ids).split(",") if p.strip().isdigit()]
        thread_id = thread_ids[0] if thread_ids else self.report_thread_id
        return chat_id, thread_id

    def get_opname_target_chat_and_thread(self) -> tuple[int | None, int | None]:
        """Ambil target chat_id dan thread_id untuk ringkasan closing & pengingat opname etalase."""
        raw_chat = (
            self.opname_chat_id
            or self.produksi_chat_id
            or self.report_chat_id
            or self.dashboard_pin_chat_id
        )
        if not raw_chat:
            return None, None
        first_chat = str(raw_chat).split(",")[0].strip()
        try:
            chat_id = int(first_chat)
        except ValueError:
            return None, None
        thread_ids = [int(p.strip()) for p in str(self.opname_thread_ids).split(",") if p.strip().isdigit()]
        thread_id = thread_ids[0] if thread_ids else self.report_thread_id
        return chat_id, thread_id

    def is_admin_telegram(self, telegram_id: int | str | None) -> bool:
        """Cek apakah Telegram user ID termasuk admin/owner."""
        if telegram_id is None:
            return False
        raw = self.admin_telegram_ids or self.dashboard_pin_chat_id or ""
        ids = {p.strip() for p in str(raw).split(",") if p.strip()}
        return str(telegram_id).strip() in ids

    @staticmethod
    def _parse_model_list(raw: str, active_model: str = "") -> list[str]:
        """Parse daftar model dipisah koma sambil menjaga urutan dan keunikan."""
        seen: set[str] = set()
        models: list[str] = []
        for item in [active_model, *(str(raw or "").split(","))]:
            cleaned = str(item or "").strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                models.append(cleaned)
        return models

    @staticmethod
    def _is_api_key_configured(key: str | None) -> bool:
        """Cek apakah API key terisi dengan nilai non-placeholder."""
        cleaned = (key or "").strip()
        return bool(
            cleaned
            and not cleaned.startswith("sk-your-")
            and not cleaned.startswith("sk-or-your-")
            and cleaned != "sk-test-sumopod-key"
        )

    @staticmethod
    def normalize_ai_provider(provider: str | None, fallback: str = "openrouter") -> str:
        """Normalisasi ID provider (memetakan legacy 'classai' ke 'openrouter')."""
        cleaned = (provider or "").strip().lower()
        if cleaned in ("openrouter", "classai"):
            return "openrouter"
        if cleaned == "sumopod":
            return "sumopod"
        return fallback

    def build_ai_headers(self, api_key: str, url: str = "") -> dict[str, str]:
        """Susun HTTP headers untuk OpenAI-compatible AI router termasuk header OpenRouter."""
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        if "openrouter.ai" in (url or "").lower():
            headers["HTTP-Referer"] = self.public_dashboard_url
            headers["X-Title"] = "CatatanPengeluaran Historycake"
        return headers

    def get_ai_chat_catalog(self) -> dict[str, Any]:
        """Bangun katalog provider (OpenRouter & Sumopod) dan opsi model untuk AI Chat."""
        openrouter_models = self._parse_model_list(
            self.ai_chat_openrouter_models, self.ai_analysis_model
        )
        sumopod_models = self._parse_model_list(
            self.ai_chat_sumopod_models, self.sumopod_model
        )
        openrouter_configured = self._is_api_key_configured(self.ai_analysis_api_key)
        sumopod_configured = self._is_api_key_configured(self.sumopod_api_key)

        default_provider = self.normalize_ai_provider(self.ai_chat_default_provider, fallback="openrouter")

        # Jika provider default belum punya key tapi provider lain punya, pakai yang siap dipakai
        effective_provider = default_provider
        if default_provider == "openrouter" and not openrouter_configured and sumopod_configured:
            effective_provider = "sumopod"
        elif default_provider == "sumopod" and not sumopod_configured and openrouter_configured:
            effective_provider = "openrouter"

        providers = [
            {
                "id": "openrouter",
                "label": "OpenRouter",
                "configured": openrouter_configured,
                "url": self.ai_analysis_url,
                "default_model": self.ai_analysis_model or (openrouter_models[0] if openrouter_models else ""),
                "models": openrouter_models,
            },
            {
                "id": "sumopod",
                "label": "Sumopod",
                "configured": sumopod_configured,
                "url": self.sumopod_url,
                "default_model": self.sumopod_model or (sumopod_models[0] if sumopod_models else ""),
                "models": sumopod_models,
            },
        ]

        selected_provider_info = next(p for p in providers if p["id"] == effective_provider)
        explicit_default_model = (self.ai_chat_default_model or "").strip()
        default_model = (
            explicit_default_model
            if explicit_default_model and effective_provider == default_provider
            else selected_provider_info["default_model"]
        )

        return {
            "ok": True,
            "default_provider": effective_provider,
            "configured_default_provider": default_provider,
            "default_model": default_model,
            "providers": providers,
        }

    # Kategori yang valid (fix, tidak perlu dari env)
    valid_categories: list[str] = [
        "Bahan Kue", "Bahan Minuman", "Kebersihan", "Kantor",
        "Kemasan", "Operasional", "Topper & Mainan", "Renovasi",
        "Asset", "Iuran", "Tukar Cash", "Ongkir",
        "Gaji", "Sewa", "Marketing", "Software", "Maintenance"
    ]

    # Metode pembayaran yang valid (sesuai master data, default)
    valid_payment_methods: list[str] = [
        "Tunai", "Transfer", "QRIS", "Debit", "Kredit", "COD"
    ]

    @property
    def public_dashboard_url(self) -> str:
        """URL dashboard yang bisa dibuka user dari Telegram.

        Prioritas: DASHBOARD_URL → turunan WEBHOOK_URL → localhost (dev).
        """
        if self.dashboard_url:
            url = self.dashboard_url.rstrip("/")
            if url.endswith("/app"):
                return url
            return url + "/app"
        if self.webhook_url.startswith(("http://", "https://")):
            base = self.webhook_url.rstrip("/")
            if base.endswith("/webhook"):
                base = base[: -len("/webhook")]
            return base + "/app"
        return f"http://localhost:{self.app_port}/app"

    @model_validator(mode="before")
    @classmethod
    def _treat_blank_values_as_unset(cls, values: Any) -> Any:
        """Anggap nilai kosong ("") dari .env sebagai "tidak di-set".

        Tanpa ini, baris seperti `DASHBOARD_PIN_THREAD_ID=` pada .env dikirim
        sebagai string kosong dan gagal di-parse Pydantic untuk field non-string
        (mis. `int | None`), sehingga aplikasi gagal start. Dengan penanganan ini,
        nilai kosong berarti "pakai default" (atau `None` untuk field opsional),
        sehingga menghapus isi sebuah baris di .env selalu aman.
        """
        if not isinstance(values, dict):
            return values

        return {
            key: value
            for key, value in values.items()
            if not (isinstance(value, str) and not value.strip())
        }


@lru_cache()
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
