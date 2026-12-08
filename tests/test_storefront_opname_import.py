"""
tests/test_storefront_opname_import.py — Uji parser, importer Google Sheet/Excel, dan API import Opname & Produksi.
"""
from __future__ import annotations

import io
from datetime import date, datetime
from pathlib import Path

import openpyxl
import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from app.models.production import ProductionEntry
from app.models.storefront_opname import (
    StorefrontOpnameLine,
    StorefrontOpnameSession,
    StorefrontSku,
)
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token
from app.services.google_sheet_fetch import extract_google_sheet_id
from app.services.storefront_opname_import_service import import_storefront_opname_file
from tests.test_production_excel_import import _build_sample_production_xlsx


def _build_sample_opname_xlsx(path: Path) -> Path:
    wb = openpyxl.Workbook()
    ws_dash = wb.active
    ws_dash.title = "DASHBOARD"
    ws_dash["B1"] = "STOCK PRODUK"

    # Tab Jan: Hari 1 memiliki CLOSING di col+3 dan rumus SISA di col+4
    ws_jan = wb.create_sheet("Jan")
    ws_jan["A1"] = "NO"
    ws_jan["B1"] = "NAMA BARANG"
    ws_jan["C1"] = "SATUAN"
    ws_jan["E2"] = datetime(2026, 1, 1)
    ws_jan["E3"], ws_jan["F3"], ws_jan["G3"], ws_jan["H3"], ws_jan["I3"], ws_jan["J3"] = (
        "MASUK",
        "RETUR",
        "KELUAR",
        "CLOSING",
        "SISA",
        "SELISIH",
    )
    ws_jan["A4"], ws_jan["B4"], ws_jan["C4"], ws_jan["D4"] = 2, "Belgian Choco", "pcs", 10
    ws_jan["G4"] = 2
    ws_jan["H4"] = 8  # CLOSING fisik
    ws_jan["I4"] = "=D4+E4-G4-F4"

    # Tab Des: Hari 1 header tertulis CLOSING di col+3 namun rumus SISA sebenarnya di col+3 dan fisik di col+4
    ws_des = wb.create_sheet("Des")
    ws_des["A1"] = "NO"
    ws_des["B1"] = "NAMA BARANG"
    ws_des["C1"] = "SATUAN"
    ws_des["E2"] = datetime(2026, 12, 1)
    ws_des["E3"], ws_des["F3"], ws_des["G3"], ws_des["H3"], ws_des["I3"], ws_des["J3"] = (
        "MASUK",
        "RETUR",
        "KELUAR",
        "CLOSING",
        "SISA",
        "SELISIH",
    )
    # Row 4: Dessert Box Mini normal + typo
    ws_des["A4"], ws_des["B4"], ws_des["C4"], ws_des["D4"] = 2, "Belgian Choco", "pcs", 20
    ws_des["E4"], ws_des["G4"], ws_des["H4"], ws_des["I4"] = 5, 3, "=D4+E4-G4-F4", 22
    # Row 5: Parent Cake Ready subtotal (harus dilewati)
    ws_des["A5"], ws_des["B5"], ws_des["C5"], ws_des["D5"] = 29, "Short Mini Cake", "Total", 10
    ws_des["I5"] = 12
    # Row 6: Child Cake Ready dengan typo
    ws_des["B6"], ws_des["C6"], ws_des["D6"] = "Fresh Strawberry Canthily", "pcs", 10
    ws_des["G6"], ws_des["H6"], ws_des["I6"] = 2, "=D6+E6-G6-F6", 9
    # Row 7: Petite Cake group header unit="pcs" (harus dilewati)
    ws_des["A7"], ws_des["B7"], ws_des["C7"], ws_des["D7"] = 35, "Petite Cake", "pcs", 24
    ws_des["I7"] = 20
    # Row 8: Child Petite Cake
    ws_des["B8"], ws_des["C8"], ws_des["D8"] = "Choco Berry", "pcs", 24
    ws_des["G8"], ws_des["H8"], ws_des["I8"] = 2, "=D8+E8-G8-F8", 20
    # Row 9: Typo Brownie + SKU seasonal baru
    ws_des["A9"], ws_des["B9"], ws_des["C9"], ws_des["D9"] = 36, "Fudgy Brownie Dark Chcoco", "pcs", 4
    ws_des["I9"] = 4
    ws_des["A10"], ws_des["B10"], ws_des["C10"], ws_des["D10"] = 99, "Belgian Choco - Eid Series", "pcs", 3
    ws_des["I10"] = 3

    wb.save(path)
    return path


def test_extract_google_sheet_id_validation():
    sid = extract_google_sheet_id(
        "https://docs.google.com/spreadsheets/d/13ykJ3gExZULjRKS7l_B0xTtqdbZmrH-cQoj7qwiFbDs/edit?gid=333826656#gid=333826656"
    )
    assert sid == "13ykJ3gExZULjRKS7l_B0xTtqdbZmrH-cQoj7qwiFbDs"
    assert extract_google_sheet_id("1UAr1s5NJyvndWBXYk8CIwsvkBGVlyeTX") == "1UAr1s5NJyvndWBXYk8CIwsvkBGVlyeTX"

    with pytest.raises(HTTPException) as exc_ssrf:
        extract_google_sheet_id("http://127.0.0.1:8000/internal")
    assert exc_ssrf.value.status_code == 400

    with pytest.raises(HTTPException) as exc_bad:
        extract_google_sheet_id("https://evil.example.com/spreadsheets/d/13ykJ3gExZULjRKS7l_B0xTtqdbZmrH-cQoj7qwiFbDs")
    assert exc_bad.value.status_code == 400


@pytest.mark.asyncio
async def test_opname_excel_import_formula_detection_and_idempotency(db, tmp_path):
    xlsx_path = _build_sample_opname_xlsx(tmp_path / "opname_sample.xlsx")

    dry = await import_storefront_opname_file(db, xlsx_path, dry_run=True)
    assert dry["dry_run"] is True
    assert dry["months_processed"] == ["Jan", "Des"]
    assert dry["date_count"] == 2
    assert dry["inserted_sessions"] == 2
    assert "Belgian Choco - Eid Series" in dry["created_skus"]
    assert (await db.execute(select(func.count(StorefrontOpnameSession.id)))).scalar() == 0

    live = await import_storefront_opname_file(db, xlsx_path, dry_run=False)
    await db.commit()
    assert live["inserted_sessions"] == 2
    assert live["warnings"] == []

    # Verifikasi Jan 1 (closing offset 3 = 8)
    jan_line = (
        await db.execute(
            select(StorefrontOpnameLine).where(
                StorefrontOpnameLine.opname_date == date(2026, 1, 1),
                StorefrontOpnameLine.sku_name_snapshot == "Belgian Choco",
            )
        )
    ).scalar_one()
    assert jan_line.closing_physical_qty == 8

    # Verifikasi Des 1: Petite Cake subtotal dilewati & Choco Berry + Typo Brownie/Chantily cocok
    des_lines = (
        await db.execute(
            select(StorefrontOpnameLine).where(StorefrontOpnameLine.opname_date == date(2026, 12, 1))
        )
    ).scalars().all()
    names_des = {ln.sku_name_snapshot: ln for ln in des_lines}
    assert "Petite Cake" not in names_des
    assert "Short Mini Cake" not in names_des
    assert names_des["Short Mini Cake - Fresh Strawberry Chantily"].closing_physical_qty == 9
    assert names_des["Choco Berry"].closing_physical_qty == 20
    assert names_des["Fudgy Brownie Dark Choco"].closing_physical_qty == 4

    # SKU musiman baru dibuat nonaktif (arsip) agar lembar aktif tetap bersih
    archived_sku = (
        await db.execute(
            select(StorefrontSku).where(StorefrontSku.name == "Belgian Choco - Eid Series")
        )
    ).scalar_one()
    assert archived_sku.is_active is False

    # Re-run idempoten
    rerun = await import_storefront_opname_file(db, xlsx_path, dry_run=False)
    assert rerun["inserted_sessions"] == 0
    assert rerun["skipped_existing_dates"] == ["2026-01-01", "2026-12-01"]


@pytest.mark.asyncio
async def test_import_api_endpoints_rbac_and_google_sheet(client, db, tmp_path, monkeypatch):
    prod_path = _build_sample_production_xlsx(tmp_path / "prod_api.xlsx")
    opname_path = _build_sample_opname_xlsx(tmp_path / "opname_api.xlsx")

    admin_cookies = {SESSION_COOKIE_NAME: create_session_token(role="admin")}
    staff_cookies = {SESSION_COOKIE_NAME: create_session_token(role="staff")}

    # Staff dilarang mengimpor sheet
    r_denied = await client.post(
        "/api/v1/production/import/excel",
        files={"file": ("prod.xlsx", prod_path.read_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        data={"dry_run": "true"},
        cookies=staff_cookies,
    )
    assert r_denied.status_code == 403

    # Upload file bukan .xlsx ditolak
    r_bad_ext = await client.post(
        "/api/v1/opname-etalase/import/excel",
        files={"file": ("bad.csv", b"a,b,c", "text/csv")},
        data={"dry_run": "true"},
        cookies=admin_cookies,
    )
    assert r_bad_ext.status_code == 400

    # Admin dry-run & live import Produksi via upload Excel
    r_prod_dry = await client.post(
        "/api/v1/production/import/excel",
        files={"file": ("prod.xlsx", prod_path.read_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        data={"dry_run": "true", "year": "2026", "month": "11"},
        cookies=admin_cookies,
    )
    assert r_prod_dry.status_code == 200
    assert r_prod_dry.json()["total_parsed_rows"] == 5

    r_prod_live = await client.post(
        "/api/v1/production/import/excel",
        files={"file": ("prod.xlsx", prod_path.read_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        data={"dry_run": "false", "year": "2026", "month": "11"},
        cookies=admin_cookies,
    )
    assert r_prod_live.status_code == 200
    assert r_prod_live.json()["inserted_entries"] == 5
    assert (await db.execute(select(func.count(ProductionEntry.id)))).scalar() == 5

    # Mock fetch_google_sheet_as_xlsx untuk uji endpoint Google Sheet Opname
    async def fake_fetch(url_or_id: str, **_kwargs):
        return "13ykJ3gExZULjRKS7l_B0xTtqdbZmrH-cQoj7qwiFbDs", opname_path.read_bytes()

    monkeypatch.setattr("app.api.storefront_opname.fetch_google_sheet_as_xlsx", fake_fetch)

    r_op_gs = await client.post(
        "/api/v1/opname-etalase/import/google-sheet",
        json={
            "sheet_url": "https://docs.google.com/spreadsheets/d/13ykJ3gExZULjRKS7l_B0xTtqdbZmrH-cQoj7qwiFbDs/edit",
            "dry_run": False,
            "months": ["Des"],
        },
        cookies=admin_cookies,
    )
    assert r_op_gs.status_code == 200
    body = r_op_gs.json()
    assert body["months_processed"] == ["Des"]
    assert body["inserted_sessions"] == 1
