"""
app/services/production_excel_import_service.py - Parser & Backfill Importer untuk Workbook Produksi Excel.
"""
from __future__ import annotations

import calendar
import re
import tempfile
from collections import defaultdict
from datetime import date
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.menu_product import MenuProduct
from app.models.production import ProductionBatch, ProductionEntry
from app.services.production_catalog_service import (
    cake_stock_menu_name,
    normalize_size_label,
    normalize_token,
    sync_production_catalog,
)
from app.services.production_service import (
    LEGACY_CUSTOM_SIZE,
    create_production_batch,
)


def _safe_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return int(val)
    s = str(val).strip().rstrip(".")
    if s.isdigit():
        return int(s)
    return None


def _resolve_sheet_year_month(ws, wb, default_year: int | None, default_month: int | None) -> tuple[int, int]:
    """Ambil bulan/tahun dari M1/W1 sheet atau DASHBOARD!C1/G1."""
    m_val = _safe_int(ws["M1"].value)
    y_val = _safe_int(ws["W1"].value)
    if (m_val is None or y_val is None) and "DASHBOARD" in wb.sheetnames:
        dash = wb["DASHBOARD"]
        m_val = m_val or _safe_int(dash["C1"].value)
        y_val = y_val or _safe_int(dash["G1"].value)
    today = date.today()
    resolved_year = default_year or y_val or today.year
    resolved_month = default_month or m_val or today.month
    return resolved_year, max(1, min(12, resolved_month))


def _extract_day_columns(ws, day_row: int, year: int, month: int) -> dict[int, date]:
    """Petakan indeks kolom (C..AG) menjadi objek date sesuai jumlah hari pada bulan target."""
    max_day = calendar.monthrange(year, month)[1]
    col_dates: dict[int, date] = {}
    for c in range(3, 34):
        raw_d = _safe_int(ws.cell(day_row, c).value)
        if raw_d is not None and 1 <= raw_d <= max_day:
            col_dates[c] = date(year, month, raw_d)
    return col_dates


def _parse_numeric_cell(
    raw_val: Any,
    *,
    sheet_name: str,
    coord: str,
    warnings: list[str],
) -> float | None:
    if raw_val is None or raw_val == "":
        return None
    if isinstance(raw_val, (int, float)):
        num = float(raw_val)
        return num if num > 0 else None
    s = str(raw_val).strip()
    if s.startswith("="):
        return None
    try:
        num = float(s.replace(",", "."))
        return num if num > 0 else None
    except ValueError:
        warnings.append(f"Sel non-numerik diabaikan di {sheet_name}!{coord}: {raw_val!r}")
        return None


def parse_production_excel_workbook(
    file_path: str | Path,
    *,
    year: int | None = None,
    month: int | None = None,
) -> dict[str, Any]:
    """Baca 4 sheet produksi dari workbook Excel dan hasilkan baris produksi terstruktur."""
    try:
        import openpyxl
    except ImportError as exc:
        raise RuntimeError(
            "Library openpyxl belum terpasang. Jalankan: pip install openpyxl"
        ) from exc

    wb = openpyxl.load_workbook(str(file_path), data_only=True)
    sheet_map = {name.strip().lower(): name for name in wb.sheetnames}

    parsed_rows: list[dict[str, Any]] = []
    warnings: list[str] = []

    # 1. Cake Ready
    if "cake ready" in sheet_map:
        sname = sheet_map["cake ready"]
        ws = wb[sname]
        s_year, s_month = _resolve_sheet_year_month(ws, wb, year, month)
        day_cols = _extract_day_columns(ws, 4, s_year, s_month)
        for r in range(5, ws.max_row + 1):
            a_val = ws.cell(r, 1).value
            b_val = (ws.cell(r, 2).value or "")
            b_clean = re.sub(r"\s+", " ", str(b_val)).strip()
            a_low = normalize_token(str(a_val or ""))
            b_low = normalize_token(b_clean)
            if a_low == "total" or b_low in ("", "rata-rata"):
                continue
            if _safe_int(a_val) is None:
                continue
            parts = [p.strip() for p in b_clean.split(" - ", 1)]
            flavor = parts[1] if len(parts) == 2 else None
            for col_idx, p_date in day_cols.items():
                coord = f"{openpyxl.utils.get_column_letter(col_idx)}{r}"
                qty = _parse_numeric_cell(ws.cell(r, col_idx).value, sheet_name=sname, coord=coord, warnings=warnings)
                if qty:
                    parsed_rows.append(
                        {
                            "production_date": p_date,
                            "stream_type": "cake_ready",
                            "product_name_snapshot": b_clean,
                            "category_snapshot": "Cake Ready",
                            "flavor": flavor,
                            "size_label": None,
                            "qty_good": qty,
                        }
                    )

    # 2. Cake Stock
    if "cake stock" in sheet_map:
        sname = sheet_map["cake stock"]
        ws = wb[sname]
        s_year, s_month = _resolve_sheet_year_month(ws, wb, year, month)
        day_cols = _extract_day_columns(ws, 3, s_year, s_month)
        current_flavor: str | None = None
        for r in range(4, ws.max_row + 1):
            a_val = ws.cell(r, 1).value
            b_val = ws.cell(r, 2).value
            c_val = ws.cell(r, 3).value
            a_low = normalize_token(str(a_val or ""))
            if a_low == "total":
                continue
            if a_val is None and b_val is None and isinstance(c_val, str) and c_val.strip():
                current_flavor = c_val.strip()
                continue
            if _safe_int(a_val) is None or not b_val:
                continue
            size_raw = re.sub(r"\s+", " ", str(b_val)).strip()
            canon_size = normalize_size_label(size_raw) or size_raw
            flavor_clean = (current_flavor or "Coklat").strip()
            p_name = cake_stock_menu_name(flavor_clean, canon_size)
            for col_idx, p_date in day_cols.items():
                coord = f"{openpyxl.utils.get_column_letter(col_idx)}{r}"
                qty = _parse_numeric_cell(ws.cell(r, col_idx).value, sheet_name=sname, coord=coord, warnings=warnings)
                if qty:
                    parsed_rows.append(
                        {
                            "production_date": p_date,
                            "stream_type": "cake_stock",
                            "product_name_snapshot": p_name,
                            "category_snapshot": "Cake Stock",
                            "flavor": flavor_clean,
                            "size_label": canon_size,
                            "qty_good": qty,
                        }
                    )

    # 3. Custom
    if "custom" in sheet_map:
        sname = sheet_map["custom"]
        ws = wb[sname]
        s_year, s_month = _resolve_sheet_year_month(ws, wb, year, month)
        day_cols = _extract_day_columns(ws, 4, s_year, s_month)
        for r in range(5, ws.max_row + 1):
            a_val = ws.cell(r, 1).value
            b_val = ws.cell(r, 2).value
            if normalize_token(str(a_val or "")) == "total" or _safe_int(a_val) is None or not b_val:
                continue
            flavor_clean = re.sub(r"\s+", " ", str(b_val)).strip()
            for col_idx, p_date in day_cols.items():
                coord = f"{openpyxl.utils.get_column_letter(col_idx)}{r}"
                qty = _parse_numeric_cell(ws.cell(r, col_idx).value, sheet_name=sname, coord=coord, warnings=warnings)
                if qty:
                    parsed_rows.append(
                        {
                            "production_date": p_date,
                            "stream_type": "custom",
                            "product_name_snapshot": f"Custom - {flavor_clean}",
                            "category_snapshot": "Custom",
                            "flavor": flavor_clean,
                            "size_label": LEGACY_CUSTOM_SIZE,
                            "qty_good": qty,
                        }
                    )

    # 4. Dessert Box, Brownies, Cookies, Petite
    batch_sheet_name = next(
        (orig for norm, orig in sheet_map.items() if "dessert box" in norm),
        None,
    )
    if batch_sheet_name:
        ws = wb[batch_sheet_name]
        s_year, s_month = _resolve_sheet_year_month(ws, wb, year, month)
        day_cols = _extract_day_columns(ws, 4, s_year, s_month)
        current_cat = "Dessert Box"
        for r in range(5, ws.max_row + 1):
            a_val = ws.cell(r, 1).value
            b_val = ws.cell(r, 2).value
            a_str = re.sub(r"\s+", " ", str(a_val or "")).strip()
            a_low = normalize_token(a_str)
            if a_low == "total":
                continue
            if a_str and not _safe_int(a_str) and not b_val:
                current_cat = a_str
                continue
            if _safe_int(a_val) is None or not b_val:
                continue
            variant = re.sub(r"\s+", " ", str(b_val)).strip()
            p_name = f"{current_cat} - {variant}"
            for col_idx, p_date in day_cols.items():
                coord = f"{openpyxl.utils.get_column_letter(col_idx)}{r}"
                qty = _parse_numeric_cell(ws.cell(r, col_idx).value, sheet_name=batch_sheet_name, coord=coord, warnings=warnings)
                if qty:
                    parsed_rows.append(
                        {
                            "production_date": p_date,
                            "stream_type": "batch_pastry",
                            "product_name_snapshot": p_name,
                            "category_snapshot": current_cat,
                            "flavor": variant,
                            "size_label": None,
                            "qty_good": qty,
                        }
                    )

    return {
        "rows": parsed_rows,
        "warnings": warnings,
    }


async def import_production_excel_file(
    db: AsyncSession,
    file_path: str | Path,
    *,
    dry_run: bool = False,
    year: int | None = None,
    month: int | None = None,
    source_name: str | None = None,
    actor: str = "import:excel",
) -> dict[str, Any]:
    """
    Impor data produksi historis dari file Excel ke PostgreSQL/SQLite secara idempoten.
    Mengisi is_historical_backfill=True agar saldo live Cake Stock tidak terdistorsi.
    """
    await sync_production_catalog(db)
    await db.flush()

    parsed = parse_production_excel_workbook(file_path, year=year, month=month)
    rows = parsed["rows"]
    warnings = parsed["warnings"]

    menus = (await db.execute(select(MenuProduct))).scalars().all()
    menu_by_norm = {normalize_token(m.name): m for m in menus}

    # Cek entri historical backfill yang sudah ada agar import ulang 100% idempoten
    existing_res = await db.execute(
        select(
            ProductionEntry.production_date,
            ProductionEntry.stream_type,
            ProductionEntry.product_name_snapshot,
        )
        .join(ProductionBatch, ProductionBatch.id == ProductionEntry.batch_id)
        .where(ProductionBatch.is_historical_backfill.is_(True))
    )
    existing_keys = {
        (r[0], str(r[1]), normalize_token(r[2])) for r in existing_res.all()
    }

    by_date: dict[date, list[dict[str, Any]]] = defaultdict(list)
    skipped_duplicates = 0
    unmapped_names: set[str] = set()

    for row in rows:
        p_date = row["production_date"]
        key = (p_date, row["stream_type"], normalize_token(row["product_name_snapshot"]))
        if key in existing_keys:
            skipped_duplicates += 1
            continue
        existing_keys.add(key)

        m_obj = menu_by_norm.get(normalize_token(row["product_name_snapshot"]))
        if not m_obj and row["stream_type"] != "custom":
            unmapped_names.add(row["product_name_snapshot"])

        by_date[p_date].append(
            {
                "stream_type": row["stream_type"],
                "menu_product_id": m_obj.id if m_obj else None,
                "product_name_snapshot": m_obj.name if m_obj else row["product_name_snapshot"],
                "category_snapshot": row["category_snapshot"],
                "flavor": row["flavor"],
                "size_label": row["size_label"],
                "qty_good": row["qty_good"],
                "qty_reject": 0,
            }
        )

    inserted_entries = sum(len(v) for v in by_date.values())
    inserted_batches = len(by_date)
    display_source = source_name or Path(file_path).name

    if not dry_run:
        for p_date in sorted(by_date.keys()):
            await create_production_batch(
                db,
                {
                    "production_date": p_date,
                    "source_channel": "excel_import",
                    "is_historical_backfill": True,
                    "notes": f"Import historis dari {display_source}",
                    "entries": by_date[p_date],
                },
                actor=actor,
            )
        await db.flush()

    return {
        "dry_run": dry_run,
        "total_parsed_rows": len(rows),
        "inserted_batches": inserted_batches,
        "inserted_entries": inserted_entries,
        "skipped_duplicates": skipped_duplicates,
        "unmapped_products": sorted(unmapped_names),
        "warnings": warnings,
    }


async def import_production_excel_bytes(
    db: AsyncSession,
    content: bytes,
    *,
    source_name: str,
    dry_run: bool = True,
    year: int | None = None,
    month: int | None = None,
    actor: str = "import:excel",
) -> dict[str, Any]:
    """Impor workbook produksi dari bytes (.xlsx upload atau Google Sheet export)."""
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
            tmp.write(content)
            tmp_path = Path(tmp.name)
        return await import_production_excel_file(
            db,
            tmp_path,
            dry_run=dry_run,
            year=year,
            month=month,
            source_name=source_name,
            actor=actor,
        )
    finally:
        if tmp_path and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
