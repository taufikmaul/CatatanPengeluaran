"""
tests/test_production_excel_import.py - Uji parser & idempotent historical backfill Excel produksi.
"""
from __future__ import annotations

from datetime import date
from pathlib import Path

import openpyxl
import pytest
from sqlalchemy import func, select

from app.models.production import BaseCakeStockLedger, ProductionEntry
from app.services.production_excel_import_service import import_production_excel_file
from app.services.production_service import LEGACY_CUSTOM_SIZE


def _build_sample_production_xlsx(path: Path) -> Path:
    wb = openpyxl.Workbook()
    ws_dash = wb.active
    ws_dash.title = "DASHBOARD"
    ws_dash["C1"] = 11
    ws_dash["G1"] = 2026

    # Cake Ready
    ws_cr = wb.create_sheet("Cake Ready")
    ws_cr["M1"] = 11
    ws_cr["W1"] = 2026
    ws_cr["C4"] = 1
    ws_cr["D4"] = 2
    ws_cr["A5"] = 1
    ws_cr["B5"] = "Bogel Cake - Belgian Choco"
    ws_cr["C5"] = 10
    ws_cr["D5"] = 5
    ws_cr["A6"] = "Total"
    ws_cr["C6"] = "=SUM(C5:C5)"

    # Cake Stock (with trailing space + stray 'd' typo)
    ws_cs = wb.create_sheet("Cake Stock ")
    ws_cs["M1"] = 11
    ws_cs["W1"] = 2026
    ws_cs["C3"] = 1
    ws_cs["D3"] = 2
    ws_cs["C4"] = "Coklat"
    ws_cs["A5"] = 1
    ws_cs["B5"] = "Bogel (7 cm)"
    ws_cs["C5"] = 30
    ws_cs["D5"] = "d"  # sel corrupt non-numerik
    ws_cs["A6"] = "Total"

    # Custom (tanpa kolom ukuran)
    ws_cu = wb.create_sheet("Custom")
    ws_cu["M1"] = 11
    ws_cu["W1"] = 2026
    ws_cu["C4"] = 1
    ws_cu["A5"] = 1
    ws_cu["B5"] = "Belgian Choco"
    ws_cu["C5"] = 4
    ws_cu["A6"] = "Total"

    # Dessert Box, Brownies, Cookies,
    ws_db = wb.create_sheet("Dessert Box, Brownies, Cookies,")
    ws_db["M1"] = 11
    ws_db["W1"] = 2026
    ws_db["C4"] = 1
    ws_db["A5"] = "Petite"
    ws_db["A6"] = 1
    ws_db["B6"] = "Dubai Chewy"
    ws_db["C6"] = 12
    ws_db["A7"] = "Total"

    wb.save(path)
    return path


@pytest.mark.asyncio
async def test_excel_import_dry_run_sanitization_and_idempotency(db, tmp_path):
    xlsx_path = _build_sample_production_xlsx(tmp_path / "prod_sample.xlsx")

    dry = await import_production_excel_file(db, xlsx_path, dry_run=True)
    assert dry["dry_run"] is True
    assert dry["total_parsed_rows"] == 5
    assert len(dry["warnings"]) == 1
    assert "Cake Stock !D5" in dry["warnings"][0]
    assert (await db.execute(select(func.count(ProductionEntry.id)))).scalar() == 0

    live = await import_production_excel_file(db, xlsx_path, dry_run=False)
    await db.commit()
    assert live["dry_run"] is False
    assert live["inserted_entries"] == 5
    assert live["skipped_duplicates"] == 0

    # Saldo live BaseCakeStockLedger harus tetap kosong karena historical_backfill=True
    assert (await db.execute(select(func.count(BaseCakeStockLedger.id)))).scalar() == 0

    custom_entry = (
        await db.execute(select(ProductionEntry).where(ProductionEntry.stream_type == "custom"))
    ).scalar_one()
    assert custom_entry.size_label == LEGACY_CUSTOM_SIZE
    assert custom_entry.production_date == date(2026, 11, 1)

    # Jalankan ulang -> 100% idempoten
    rerun = await import_production_excel_file(db, xlsx_path, dry_run=False)
    assert rerun["inserted_entries"] == 0
    assert rerun["skipped_duplicates"] == 5
