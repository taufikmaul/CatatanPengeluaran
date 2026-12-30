"""Smoke test untuk app/main.py, dashboard, dan konsistensi skema."""

from __future__ import annotations

import os
from pathlib import Path
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.connection import Base, get_db
from app.main import app, frontend_dist
from app.services.dashboard_auth_service import create_session_token, SESSION_COOKIE_NAME


@pytest.fixture
async def client(db: AsyncSession):
    async def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


class TestUtilityEndpoints:
    async def test_root_reports_running(self, client):
        response = await client.get("/")
        body = response.json()

        assert response.status_code == 200
        assert body["status"] == "running"
        assert body["agent"] == "Hermes"
        assert body["dashboard"] == "/app"

    async def test_health_check(self, client):
        response = await client.get("/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}

    async def test_static_caching_and_gzip_headers(self, client):
        if not os.path.exists(os.path.join(frontend_dist, "index.html")):
            pytest.skip("frontend/dist belum tersedia di host")

        app_resp = await client.get("/app", headers={"Accept-Encoding": "gzip"})
        assert app_resp.status_code == 200
        assert app_resp.headers.get("cache-control") == "no-cache, must-revalidate"

        manifest_resp = await client.get("/app/manifest.webmanifest")
        assert manifest_resp.status_code == 200
        assert "application/manifest+json" in (manifest_resp.headers.get("content-type") or "")

        sw_resp = await client.get("/app/sw.js")
        assert sw_resp.status_code == 200
        assert "javascript" in (sw_resp.headers.get("content-type") or "")
        assert "no-cache" in (sw_resp.headers.get("cache-control") or "")

        asset_files = list((Path(frontend_dist) / "assets").glob("*.js"))
        assert asset_files, "JS assets harus tersedia setelah build"
        asset_name = asset_files[0].name
        asset_resp = await client.get(
            f"/app/assets/{asset_name}",
            headers={"Accept-Encoding": "gzip"},
        )
        assert asset_resp.status_code == 200
        assert asset_resp.headers.get("cache-control") == "public, max-age=31536000, immutable"
        if asset_files[0].stat().st_size > 1024:
            assert asset_resp.headers.get("content-encoding") == "gzip"


class TestDashboardRedirects:
    async def test_dashboard_redirects_to_app(self, client):
        response = await client.get("/dashboard", follow_redirects=False)
        assert response.status_code == 307
        assert response.headers["location"] == "/app"

    async def test_dashboard_subpath_redirects_to_app(self, client):
        for path in ["/dashboard/login", "/dashboard/config", "/dashboard/import"]:
            response = await client.get(path, follow_redirects=False)
            assert response.status_code == 307
            assert response.headers["location"] == "/app"



class TestSchemaConsistency:
    async def test_all_expected_tables_exist(self, engine):
        async with engine.connect() as conn:
            tables = await conn.run_sync(
                lambda sync_conn: set(inspect(sync_conn).get_table_names())
            )

        assert {"users", "expenses", "sessions", "dashboard_pins", "dashboard_access_logs"} <= tables

    async def test_users_table_has_unique_telegram_id(self, engine):
        async with engine.connect() as conn:
            indexes = await conn.run_sync(
                lambda c: inspect(c).get_indexes("users")
            )

        telegram_indexes = [i for i in indexes if i["column_names"] == ["telegram_id"]]
        assert telegram_indexes, "index telegram_id harus ada"
        # SQLite mengembalikan 1/0 sementara PostgreSQL mengembalikan bool.
        assert bool(telegram_indexes[0]["unique"]) is True

    async def test_expenses_has_foreign_key_to_users(self, engine):
        async with engine.connect() as conn:
            fks = await conn.run_sync(
                lambda c: inspect(c).get_foreign_keys("expenses")
            )

        assert any(fk["referred_table"] == "users" for fk in fks)

    async def test_models_metadata_matches_alembic_target(self):
        """Alembic memakai Base.metadata yang sama; pastikan tabel terdaftar."""
        assert set(Base.metadata.tables) == {
            "users",
            "expenses",
            "expense_payments",
            "sessions",
            "dashboard_pins",
            "dashboard_access_logs",
            "master_items",
            "master_item_packagings",
            "suppliers",
            "monthly_budgets",
            "expense_logs",
            "master_data_options",
            "system_settings",
            "purchase_requests",
            "purchase_request_items",
            "background_jobs",
            "bank_accounts",
            "incoming_transactions",
            "incoming_transaction_items",
            "incoming_payments",
            "bank_transfers",
            "transfer_proofs",
            "invoice_proofs",
            "accounting_entries",
            "loan_facilities",
            "loan_installments",
            "employee_loans",
            "employee_loan_payments",
            "prepaid_expenses",
            "prepaid_amortizations",
            "inventory_opnames",
            "journal_adjustments",
            "journal_adjustment_lines",
            "accounting_period_locks",
            "menu_products",
            "menu_ingredients",
            "custom_cake_base_mappings",
            "production_batches",
            "production_entries",
            "base_cake_stock_ledger",
            "fixed_assets",
            "asset_maintenances",
            "asset_logs",
            "ai_chat_sessions",
            "ai_chat_messages",
            "ai_error_logs",
            "production_batches",
            "production_entries",
            "base_cake_stock_ledger",
            "custom_cake_base_mappings",
            "storefront_skus",
            "storefront_opname_sessions",
            "storefront_opname_lines",
            "inventory_lots",
            "inventory_movements",
            "material_opname_sessions",
            "material_opname_lines",
            "master_item_steward_runs",
            "master_item_cleanup_proposals",
            "master_item_duplicate_rejections",
            "staff_accounts",
            "webauthn_credentials",
            "webauthn_challenges",
            "storage_racks",
            "storage_rack_items",
            "rack_stock_movements",
        }
