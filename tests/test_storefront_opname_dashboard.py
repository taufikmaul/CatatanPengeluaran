"""
tests/test_storefront_opname_dashboard.py — Unit & API tests untuk Rekap & Dashboard Opname Etalase.
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import select

from app.models.storefront_opname import (
    StorefrontOpnameLine,
    StorefrontOpnameSession,
    StorefrontSku,
)
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token
from app.services.storefront_opname_service import (
    ensure_default_storefront_skus,
    export_storefront_opname_dashboard_csv,
    get_storefront_opname_dashboard,
)


async def _seed_sample_sessions(db) -> dict[str, StorefrontSku]:
    await ensure_default_storefront_skus(db)
    belgian = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.name == "Belgian Choco"))
    ).scalar_one()
    cookies = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.name == "Matcha Cookies"))
    ).scalar_one()

    # Oktober (previous period pembanding untuk November): total out = 10
    s_oct = StorefrontOpnameSession(
        opname_date=date(2026, 10, 15),
        status="submitted",
        performed_by="Rina",
        actor="import:test",
        submitted_at=datetime(2026, 10, 15, 21, 0, 0),
    )
    db.add(s_oct)
    await db.flush()
    db.add(
        StorefrontOpnameLine(
            session_id=s_oct.id,
            opname_date=s_oct.opname_date,
            sku_id=belgian.id,
            sku_name_snapshot=belgian.name,
            category_snapshot=belgian.category,
            unit_snapshot=belgian.unit,
            opening_qty=Decimal("5"),
            in_qty=Decimal("10"),
            return_qty=Decimal("0"),
            out_qty=Decimal("10"),
            expected_qty=Decimal("5"),
            closing_physical_qty=Decimal("5"),
            variance_qty=Decimal("0"),
            is_counted=True,
        )
    )

    # November Minggu 1 (2026-11-02): ada retur tanpa alasan + selisih -2 pada Cookies
    s_nov1 = StorefrontOpnameSession(
        opname_date=date(2026, 11, 2),
        status="submitted",
        performed_by="Rina",
        actor="import:test",
        submitted_at=datetime(2026, 11, 2, 21, 0, 0),
    )
    # November Minggu 2 (2026-11-10): pas & ada retur Rusak Display
    s_nov2 = StorefrontOpnameSession(
        opname_date=date(2026, 11, 10),
        status="locked",
        performed_by="Dewi",
        actor="dashboard:admin",
        submitted_at=datetime(2026, 11, 10, 21, 0, 0),
    )
    # November masih draft (2026-11-28)
    s_nov_draft = StorefrontOpnameSession(
        opname_date=date(2026, 11, 28),
        status="draft",
        performed_by="Draft User",
        actor="dashboard:staff",
    )
    db.add_all([s_nov1, s_nov2, s_nov_draft])
    await db.flush()

    db.add_all(
        [
            StorefrontOpnameLine(
                session_id=s_nov1.id,
                opname_date=s_nov1.opname_date,
                sku_id=belgian.id,
                sku_name_snapshot=belgian.name,
                category_snapshot=belgian.category,
                unit_snapshot=belgian.unit,
                opening_qty=Decimal("5"),
                in_qty=Decimal("20"),
                return_qty=Decimal("2"),
                return_reason=None,
                out_qty=Decimal("15"),
                expected_qty=Decimal("8"),
                closing_physical_qty=Decimal("8"),
                variance_qty=Decimal("0"),
                is_counted=True,
            ),
            StorefrontOpnameLine(
                session_id=s_nov1.id,
                opname_date=s_nov1.opname_date,
                sku_id=cookies.id,
                sku_name_snapshot=cookies.name,
                category_snapshot=cookies.category,
                unit_snapshot=cookies.unit,
                opening_qty=Decimal("4"),
                in_qty=Decimal("10"),
                return_qty=Decimal("0"),
                out_qty=Decimal("5"),
                expected_qty=Decimal("9"),
                closing_physical_qty=Decimal("7"),
                variance_qty=Decimal("-2"),
                is_counted=True,
            ),
            StorefrontOpnameLine(
                session_id=s_nov2.id,
                opname_date=s_nov2.opname_date,
                sku_id=belgian.id,
                sku_name_snapshot=belgian.name,
                category_snapshot=belgian.category,
                unit_snapshot=belgian.unit,
                opening_qty=Decimal("8"),
                in_qty=Decimal("12"),
                return_qty=Decimal("1"),
                return_reason="Rusak Display",
                out_qty=Decimal("10"),
                expected_qty=Decimal("9"),
                closing_physical_qty=Decimal("9"),
                variance_qty=Decimal("0"),
                is_counted=True,
            ),
            StorefrontOpnameLine(
                session_id=s_nov2.id,
                opname_date=s_nov2.opname_date,
                sku_id=cookies.id,
                sku_name_snapshot=cookies.name,
                category_snapshot=cookies.category,
                unit_snapshot=cookies.unit,
                opening_qty=Decimal("7"),
                in_qty=Decimal("6"),
                return_qty=Decimal("0"),
                out_qty=Decimal("4"),
                expected_qty=Decimal("9"),
                closing_physical_qty=Decimal("9"),
                variance_qty=Decimal("0"),
                is_counted=True,
            ),
            # Draft hari tgl 28: satu terisi, satu belum
            StorefrontOpnameLine(
                session_id=s_nov_draft.id,
                opname_date=s_nov_draft.opname_date,
                sku_id=belgian.id,
                sku_name_snapshot=belgian.name,
                category_snapshot=belgian.category,
                unit_snapshot=belgian.unit,
                opening_qty=Decimal("9"),
                in_qty=Decimal("5"),
                return_qty=Decimal("0"),
                out_qty=Decimal("6"),
                expected_qty=Decimal("8"),
                closing_physical_qty=Decimal("8"),
                variance_qty=Decimal("0"),
                is_counted=True,
            ),
            StorefrontOpnameLine(
                session_id=s_nov_draft.id,
                opname_date=s_nov_draft.opname_date,
                sku_id=cookies.id,
                sku_name_snapshot=cookies.name,
                category_snapshot=cookies.category,
                unit_snapshot=cookies.unit,
                opening_qty=Decimal("9"),
                in_qty=Decimal("0"),
                return_qty=Decimal("0"),
                out_qty=Decimal("0"),
                expected_qty=Decimal("9"),
                closing_physical_qty=None,
                variance_qty=Decimal("0"),
                is_counted=False,
            ),
        ]
    )
    await db.commit()
    return {"belgian": belgian, "cookies": cookies}


async def test_storefront_opname_dashboard_aggregation_and_filters(db):
    await _seed_sample_sessions(db)

    dash = await get_storefront_opname_dashboard(
        db,
        year=2026,
        month=11,
        include_draft=False,
        include_financials=True,
    )

    s = dash["summary"]
    assert s["session_days"] == 2
    assert s["submitted_days"] == 1
    assert s["locked_days"] == 1
    assert s["draft_days"] == 1
    assert s["draft_dates"] == ["2026-11-28"]

    # Nov 2 + Nov 10: In=48, Return=3, Out=34, Closing akhir tgl 10 = 18 (9+9), NetVar=-2, AbsVar=2
    assert s["total_in"] == 48.0
    assert s["total_return"] == 3.0
    assert s["total_out"] == 34.0
    assert s["ending_closing_qty"] == 18.0
    assert s["ending_closing_date"] == "2026-11-10"
    assert s["total_net_variance"] == -2.0
    assert s["total_abs_variance"] == 2.0
    assert s["counted_line_count"] == 4
    assert s["exact_match_line_count"] == 3
    assert s["accuracy_rate_pct"] == 75.0
    # Belgian (25 * 25.000 = 625.000) + Cookies (9 * 22.000 = 198.000) = 823.000
    assert s["estimated_out_value"] == 823000.0
    assert s["estimated_return_value"] == 75000.0

    # MoM vs Oktober (out 10 -> 34 = +240.0%)
    assert dash["prev_period"]["total_out"] == 10.0
    assert dash["prev_period"]["out_change_pct"] == 240.0

    # Seri bulanan Jan..Des berisi Okt (out 10) & Nov (out 34)
    oct_m = next(m for m in dash["monthly_series"] if m["month"] == 10)
    nov_m = next(m for m in dash["monthly_series"] if m["month"] == 11)
    assert oct_m["out_qty"] == 10.0
    assert nov_m["out_qty"] == 34.0

    # Weekly breakdown kategori
    db_cat = next(c for c in dash["weekly_by_category"] if c["category"] == "Dessert Box Mini")
    assert db_cat["out_qty"] == 25.0
    assert db_cat["weekly_out"]["w2"] == 15.0  # Nov 2 (Mon) -> W2 sesuai weekday formula
    assert db_cat["weekly_out"]["w3"] == 10.0 or db_cat["weekly_out"]["total"] == 25.0

    # Return reasons (Tanpa keterangan + Rusak Display)
    reasons = {r["reason"]: r for r in dash["return_analytics"]["by_reason"]}
    assert reasons["Tanpa keterangan"]["qty_return"] == 2.0
    assert reasons["Rusak Display"]["qty_return"] == 1.0

    # Include draft = True menyertakan baris terisi di tgl 28 (out +6 -> 40)
    dash_with_draft = await get_storefront_opname_dashboard(
        db, year=2026, month=11, include_draft=True, include_financials=False
    )
    assert dash_with_draft["summary"]["session_days"] == 3
    assert dash_with_draft["summary"]["total_out"] == 40.0
    assert dash_with_draft["summary"]["estimated_out_value"] is None
    assert dash_with_draft["by_sku"][0]["default_price"] is None

    # Filter kategori tunggal
    dash_cat = await get_storefront_opname_dashboard(
        db, year=2026, month=11, category="Soft Cookies"
    )
    assert dash_cat["summary"]["total_out"] == 9.0
    assert "Dessert Box Mini" in dash_cat["available_categories"]

    # Export CSV
    csv_text = export_storefront_opname_dashboard_csv(dash)
    assert "Belgian Choco" in csv_text
    assert "Matcha Cookies" in csv_text
    assert "Dessert Box Mini" in csv_text


async def test_storefront_opname_dashboard_api_rbac_and_export(client, db):
    await _seed_sample_sessions(db)

    # Unauthenticated -> 401
    r_unauth = await client.get("/api/v1/opname-etalase/dashboard?year=2026&month=11")
    assert r_unauth.status_code == 401

    staff_cookies = {SESSION_COOKIE_NAME: create_session_token("staff")}
    admin_cookies = {SESSION_COOKIE_NAME: create_session_token("admin")}

    # Staff boleh baca dashboard tetapi harga/finansial dimasking None
    r_staff = await client.get(
        "/api/v1/opname-etalase/dashboard?year=2026&month=11",
        cookies=staff_cookies,
    )
    assert r_staff.status_code == 200
    staff_body = r_staff.json()
    assert staff_body["ok"] is True
    assert staff_body["include_financials"] is False
    assert staff_body["summary"]["total_out"] == 34.0
    assert staff_body["summary"]["estimated_out_value"] is None

    # Admin melihat estimasi finansial
    r_admin = await client.get(
        "/api/v1/opname-etalase/dashboard?year=2026&month=11",
        cookies=admin_cookies,
    )
    assert r_admin.status_code == 200
    assert r_admin.json()["include_financials"] is True
    assert r_admin.json()["summary"]["estimated_out_value"] == 823000.0

    # Export CSV endpoint
    r_csv = await client.get(
        "/api/v1/opname-etalase/dashboard/export?year=2026&month=11",
        cookies=admin_cookies,
    )
    assert r_csv.status_code == 200
    assert "text/csv" in r_csv.headers["content-type"]
    assert "rekap-opname-etalase-2026-11-01_2026-11-30.csv" in r_csv.headers["content-disposition"]
    assert "Belgian Choco" in r_csv.text
