"""
app/services/storefront_opname_import_service.py — Parser & Importer Workbook Opname Etalase (Excel / Google Sheet).
"""
from __future__ import annotations

import re
import tempfile
from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.storefront_opname import (
    StorefrontOpnameLine,
    StorefrontOpnameSession,
    StorefrontSku,
)
from app.services.expense_service import record_expense_log
from app.services.storefront_opname_service import (
    _resolve_or_create_menu_for_sku,
    list_storefront_skus,
    normalize_sku_key,
)

MONTH_TAB_ALIASES: dict[str, int] = {
    "jan": 1,
    "januari": 1,
    "feb": 2,
    "februari": 2,
    "mar": 3,
    "maret": 3,
    "apr": 4,
    "april": 4,
    "mei": 5,
    "may": 5,
    "jun": 6,
    "juni": 6,
    "jul": 7,
    "juli": 7,
    "agt": 8,
    "agu": 8,
    "agustus": 8,
    "aug": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "okt": 10,
    "oct": 10,
    "oktober": 10,
    "nov": 11,
    "november": 11,
    "des": 12,
    "dec": 12,
    "desember": 12,
}

CAKE_READY_PARENT_GROUPS: tuple[str, ...] = (
    "Short Mini Cake",
    "Lunch Box Cake",
    "Tall Mini Cake",
    "Medium Cake",
    "Bouquet Flower Cake",
    "Bogel Cake",
)
_CAKE_READY_PARENT_MAP = {p.lower(): p for p in CAKE_READY_PARENT_GROUPS}

_TYPO_REPLACEMENTS: tuple[tuple[str, str], ...] = (
    ("chcoco", "choco"),
    ("canthily", "chantily"),
    ("blosoom", "blossom"),
    ("pasqure", "pasque"),
    ("calender", "calendar"),
    ("kalendar", "kalender"),
    ("frash", "fresh"),
)

_SKU_ALIAS_MAP: dict[str, str] = {
    "short mini cake - fresh strawberry chantily": "short mini cake - fresh strawberry chantily",
    "short mini cake - fresh cream strawberry": "short mini cake - fresh strawberry chantily",
    "short mini cake - fresh cream - strawberry": "short mini cake - fresh strawberry chantily",
    "medium cake - strawberry cheese (pinky garden)": "medium cake - strawberry cheese (pinky garden)",
    "bouquet flower cake - red velvet (pink blossom)": "bouquet flower cake - red velvet (pink blossom)",
    "fudgy brownie dark choco": "fudgy brownie dark choco",
    "fudgy brownie personal dark choco": "fudgy brownie personal dark choco",
    "dubai mini": "dubai mini",
}

_EMOJI_STRIP_RE = re.compile(r"[\U00010000-\U0010ffff\u2600-\u27bf]+")


def _clean_item_text(raw: Any) -> str:
    text = _EMOJI_STRIP_RE.sub("", str(raw or ""))
    return re.sub(r"\s+", " ", text).strip()


def _normalize_opname_text(raw: str) -> str:
    low = normalize_sku_key(_clean_item_text(raw))
    for bad, good in _TYPO_REPLACEMENTS:
        low = low.replace(bad, good)
    return re.sub(r"\s+", " ", low).strip()


def _safe_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return int(val)
    s = str(val).strip().rstrip(".")
    return int(s) if s.isdigit() else None


def _parse_non_negative_decimal(
    raw_val: Any,
    *,
    sheet_name: str,
    coord: str,
    warnings: list[str],
) -> Decimal | None:
    if raw_val is None or raw_val == "":
        return None
    if isinstance(raw_val, bool):
        return None
    if isinstance(raw_val, (int, float)):
        num = Decimal(str(raw_val))
        if num < 0:
            warnings.append(f"Nilai negatif diabaikan di {sheet_name}!{coord}: {raw_val!r}")
            return None
        return num.quantize(Decimal("0.01"))
    s = str(raw_val).strip()
    if not s or s.startswith("="):
        return None
    try:
        num = Decimal(s.replace(",", "."))
        if num < 0:
            warnings.append(f"Nilai negatif diabaikan di {sheet_name}!{coord}: {raw_val!r}")
            return None
        return num.quantize(Decimal("0.01"))
    except Exception:
        warnings.append(f"Sel non-numerik diabaikan di {sheet_name}!{coord}: {raw_val!r}")
        return None


def _build_canonical_sku_name(raw_name: str, parent_group: str | None) -> str:
    cleaned = _clean_item_text(raw_name)
    if parent_group and parent_group.lower() in _CAKE_READY_PARENT_MAP:
        canon_group = _CAKE_READY_PARENT_MAP[parent_group.lower()]
        if " - " in cleaned:
            left, right = [p.strip() for p in cleaned.split(" - ", 1)]
            if left and right:
                return f"{canon_group} - {left} ({right})"
        return f"{canon_group} - {cleaned}"
    return cleaned


def _infer_opname_category(raw_name: str, unit: str, parent_group: str | None) -> tuple[str, bool]:
    if parent_group and parent_group.lower() in _CAKE_READY_PARENT_MAP:
        return "Cake Ready", True
    if parent_group and parent_group.lower() == "petite cake":
        return "Petite Cake", False
    low = _normalize_opname_text(raw_name)
    if unit == "slice" or "mille crepes" in low:
        return "Mille Crepes", False
    if "cookies" in low:
        return "Soft Cookies", False
    if "brownie" in low:
        return "Fudgy Brownie", False
    if "baked cheese" in low:
        return "Baked Cheese Cake", False
    if "dubai" in low:
        return "Dubai", False
    return "Dessert Box Mini", False


def _detect_closing_offset(
    *,
    col_start: int,
    header_row: tuple[Any, ...],
    formula_rows: list[tuple[Any, ...]],
) -> int:
    """
    Deteksi posisi kolom CLOSING (offset 3 atau 4 dari awal blok tanggal).
    Pada tab Jan hari-1, rumus SISA ada di offset 4 dan CLOSING di offset 3.
    Pada Feb-Des (dan hari 2+ Jan), rumus SISA ada di offset 3 dan CLOSING di offset 4.
    """
    for row in formula_rows[3:40]:
        f3 = str(row[col_start + 3] or "") if len(row) > col_start + 3 else ""
        f4 = str(row[col_start + 4] or "") if len(row) > col_start + 4 else ""
        if f4.startswith("=") and not f3.startswith("="):
            return 3
        if f3.startswith("=") and not f4.startswith("="):
            return 4

    h3 = str(header_row[col_start + 3] or "").strip().upper() if len(header_row) > col_start + 3 else ""
    h4 = str(header_row[col_start + 4] or "").strip().upper() if len(header_row) > col_start + 4 else ""
    if h3 == "CLOSING" and h4 == "SISA":
        return 3
    return 4


def parse_storefront_opname_workbook(
    file_path: str | Path,
    *,
    months: list[str] | None = None,
) -> dict[str, Any]:
    """Baca tab bulanan (Jan-Des) dari workbook Opname Etalase dan ekstrak baris harian terstruktur."""
    try:
        import openpyxl
    except ImportError as exc:
        raise RuntimeError(
            "Library openpyxl belum terpasang. Jalankan: pip install openpyxl"
        ) from exc

    wb_values = openpyxl.load_workbook(str(file_path), data_only=True, read_only=True)
    wb_formulas = openpyxl.load_workbook(str(file_path), data_only=False, read_only=True)

    month_filter: set[int] | None = None
    if months:
        month_filter = set()
        for m in months:
            tok = str(m or "").strip().lower()
            if tok in MONTH_TAB_ALIASES:
                month_filter.add(MONTH_TAB_ALIASES[tok])
            elif tok.isdigit() and 1 <= int(tok) <= 12:
                month_filter.add(int(tok))

    parsed_rows: list[dict[str, Any]] = []
    warnings: list[str] = []
    months_processed: list[str] = []

    for sheet_name in wb_values.sheetnames:
        m_num = MONTH_TAB_ALIASES.get(sheet_name.strip().lower())
        if m_num is None:
            continue
        if month_filter is not None and m_num not in month_filter:
            continue

        ws_val = wb_values[sheet_name]
        ws_frm = wb_formulas[sheet_name]
        val_rows = list(ws_val.iter_rows(min_row=1, max_row=90, max_col=205, values_only=True))
        frm_rows = list(ws_frm.iter_rows(min_row=1, max_row=90, max_col=205, values_only=True))
        if len(val_rows) < 4:
            continue

        date_row = val_rows[1]
        header_row = val_rows[2]
        date_blocks: list[tuple[int, date, int]] = []
        for col_idx, raw_date in enumerate(date_row):
            if isinstance(raw_date, datetime):
                d_obj = raw_date.date()
            elif isinstance(raw_date, date):
                d_obj = raw_date
            else:
                continue
            clo_off = _detect_closing_offset(
                col_start=col_idx,
                header_row=header_row,
                formula_rows=frm_rows,
            )
            date_blocks.append((col_idx, d_obj, clo_off))

        if not date_blocks:
            continue

        months_processed.append(sheet_name)
        current_parent_group: str | None = None

        for r_idx in range(3, len(val_rows)):
            row = val_rows[r_idx]
            if not row or len(row) < 3:
                continue
            no_val = row[0]
            raw_name = row[1]
            raw_unit = row[2]
            name_clean = _clean_item_text(raw_name)
            unit_clean = str(raw_unit or "").strip().lower() or "pcs"

            if not name_clean:
                continue
            if name_clean.lower() in ("total", "subtotal"):
                current_parent_group = None
                continue
            if unit_clean == "total" or name_clean.lower() == "petite cake":
                current_parent_group = (
                    _CAKE_READY_PARENT_MAP.get(name_clean.lower())
                    or ("Petite Cake" if name_clean.lower() == "petite cake" else name_clean)
                )
                continue
            if _safe_int(no_val) is not None:
                current_parent_group = None

            if unit_clean not in ("pcs", "slice", "box"):
                unit_clean = "pcs"

            opening_month_raw = row[3] if len(row) > 3 else None
            opening_month = _parse_non_negative_decimal(
                opening_month_raw,
                sheet_name=sheet_name,
                coord=f"D{r_idx + 1}",
                warnings=warnings,
            ) or Decimal("0")

            canonical_name = _build_canonical_sku_name(name_clean, current_parent_group)
            category, is_seasonal = _infer_opname_category(
                name_clean, unit_clean, current_parent_group
            )

            for col_idx, d_obj, clo_off in date_blocks:
                in_raw = row[col_idx] if len(row) > col_idx else None
                ret_raw = row[col_idx + 1] if len(row) > col_idx + 1 else None
                out_raw = row[col_idx + 2] if len(row) > col_idx + 2 else None
                clo_raw = row[col_idx + clo_off] if len(row) > col_idx + clo_off else None

                in_qty = _parse_non_negative_decimal(
                    in_raw,
                    sheet_name=sheet_name,
                    coord=f"{openpyxl.utils.get_column_letter(col_idx + 1)}{r_idx + 1}",
                    warnings=warnings,
                )
                ret_qty = _parse_non_negative_decimal(
                    ret_raw,
                    sheet_name=sheet_name,
                    coord=f"{openpyxl.utils.get_column_letter(col_idx + 2)}{r_idx + 1}",
                    warnings=warnings,
                )
                out_qty = _parse_non_negative_decimal(
                    out_raw,
                    sheet_name=sheet_name,
                    coord=f"{openpyxl.utils.get_column_letter(col_idx + 3)}{r_idx + 1}",
                    warnings=warnings,
                )
                closing_qty = _parse_non_negative_decimal(
                    clo_raw,
                    sheet_name=sheet_name,
                    coord=f"{openpyxl.utils.get_column_letter(col_idx + clo_off + 1)}{r_idx + 1}",
                    warnings=warnings,
                )

                parsed_rows.append(
                    {
                        "opname_date": d_obj,
                        "sheet_name": sheet_name,
                        "raw_name": name_clean,
                        "canonical_name": canonical_name,
                        "parent_group": current_parent_group,
                        "category": category,
                        "unit": unit_clean,
                        "is_seasonal_variant": is_seasonal,
                        "opening_month_qty": opening_month,
                        "in_qty": in_qty or Decimal("0"),
                        "return_qty": ret_qty or Decimal("0"),
                        "out_qty": out_qty or Decimal("0"),
                        "closing_physical_qty": closing_qty,
                        "has_movement": any(
                            q is not None and q > 0 for q in (in_qty, ret_qty, out_qty)
                        ),
                    }
                )

    # Simpan hanya tanggal yang memiliki aktivitas (minimal 1 closing atau 1 mutasi > 0)
    by_date: dict[date, list[dict[str, Any]]] = defaultdict(list)
    for row in parsed_rows:
        by_date[row["opname_date"]].append(row)

    active_rows: list[dict[str, Any]] = []
    for d_obj in sorted(by_date.keys()):
        day_rows = by_date[d_obj]
        has_day_activity = any(
            r["closing_physical_qty"] is not None or r["has_movement"] for r in day_rows
        )
        if not has_day_activity:
            continue
        active_rows.extend(day_rows)

    wb_values.close()
    wb_formulas.close()

    return {
        "months_processed": months_processed,
        "rows": active_rows,
        "warnings": warnings,
    }


def _build_sku_lookup(skus: list[StorefrontSku]) -> dict[str, StorefrontSku]:
    lookup: dict[str, StorefrontSku] = {}
    for sku in skus:
        lookup[normalize_sku_key(sku.name)] = sku
        lookup[_normalize_opname_text(sku.name)] = sku
    return lookup


def _resolve_opname_sku(
    row: dict[str, Any],
    lookup: dict[str, StorefrontSku],
) -> StorefrontSku | None:
    canon_norm = _normalize_opname_text(row["canonical_name"])
    alias_target = _SKU_ALIAS_MAP.get(canon_norm, canon_norm)
    if alias_target in lookup:
        return lookup[alias_target]
    if canon_norm in lookup:
        return lookup[canon_norm]

    # Hanya cocokan nama polos jika bukan child Cake Ready
    if not row["parent_group"] or row["parent_group"].lower() == "petite cake":
        raw_norm = _normalize_opname_text(row["raw_name"])
        raw_alias = _SKU_ALIAS_MAP.get(raw_norm, raw_norm)
        if raw_alias in lookup:
            return lookup[raw_alias]
        if raw_norm in lookup:
            return lookup[raw_norm]

    return None


async def import_storefront_opname_file(
    db: AsyncSession,
    file_path: str | Path,
    *,
    dry_run: bool = True,
    months: list[str] | None = None,
    overwrite_existing: bool = False,
    create_missing_skus: bool = True,
    source_name: str | None = None,
    actor: str = "import:opname_excel",
) -> dict[str, Any]:
    """
    Impor histori & data berjalan Opname Etalase dari Excel/Google Sheet secara idempoten.
    SKU musiman lama yang belum ada di katalog dibuat sebagai arsip (is_active=False)
    agar lembar harian aktif tetap bersih.
    """
    await list_storefront_skus(db, include_inactive=True)
    await db.flush()

    parsed = parse_storefront_opname_workbook(file_path, months=months)
    rows = parsed["rows"]
    warnings = parsed["warnings"]

    all_skus = (
        await db.execute(select(StorefrontSku).order_by(StorefrontSku.sort_order.asc(), StorefrontSku.id.asc()))
    ).scalars().all()
    sku_lookup = _build_sku_lookup(list(all_skus))
    max_sort = int(
        (await db.execute(select(func.coalesce(func.max(StorefrontSku.sort_order), 0)))).scalar() or 0
    )

    by_date: dict[date, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        by_date[row["opname_date"]].append(row)

    created_skus: list[str] = []
    planned_created_keys: set[str] = set()
    unmatched_items: set[str] = set()

    # Siapkan peta sesi yang sudah ada
    target_dates = sorted(by_date.keys())
    existing_sessions_res = (
        await db.execute(
            select(StorefrontOpnameSession).where(StorefrontOpnameSession.opname_date.in_(target_dates))
        )
    ).scalars().all() if target_dates else []
    existing_sessions = {s.opname_date: s for s in existing_sessions_res}

    # Muat closing fisik terakhir sebelum tanggal impor paling awal untuk carryover
    prior_closings: dict[int, Decimal] = {}
    if target_dates:
        earliest_date = target_dates[0]
        prior_stmt = (
            select(
                StorefrontOpnameLine.sku_id,
                StorefrontOpnameLine.closing_physical_qty,
            )
            .join(
                StorefrontOpnameSession,
                StorefrontOpnameLine.session_id == StorefrontOpnameSession.id,
            )
            .where(
                StorefrontOpnameSession.opname_date < earliest_date,
                StorefrontOpnameSession.status.in_(("submitted", "locked")),
                StorefrontOpnameLine.closing_physical_qty.is_not(None),
            )
            .order_by(StorefrontOpnameSession.opname_date.desc(), StorefrontOpnameLine.id.desc())
        )
        for sku_id, clo_qty in (await db.execute(prior_stmt)).all():
            if sku_id not in prior_closings and clo_qty is not None:
                prior_closings[sku_id] = Decimal(str(clo_qty))

    inserted_sessions = 0
    updated_sessions = 0
    skipped_existing_dates: list[str] = []
    skipped_locked_dates: list[str] = []
    total_lines = 0
    today = date.today()
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    display_source = source_name or Path(file_path).name

    for d_obj in target_dates:
        day_rows = by_date[d_obj]
        existing_sess = existing_sessions.get(d_obj)

        if existing_sess and existing_sess.status == "locked":
            skipped_locked_dates.append(d_obj.isoformat())
            for ln in existing_sess.lines:
                if ln.closing_physical_qty is not None:
                    prior_closings[ln.sku_id] = Decimal(str(ln.closing_physical_qty))
            continue

        if existing_sess and not overwrite_existing:
            skipped_existing_dates.append(d_obj.isoformat())
            for ln in existing_sess.lines:
                if ln.closing_physical_qty is not None:
                    prior_closings[ln.sku_id] = Decimal(str(ln.closing_physical_qty))
            continue

        # Dedup per SKU dalam 1 tanggal
        dedup_day: dict[str, dict[str, Any]] = {}
        for row in day_rows:
            sku_obj = _resolve_opname_sku(row, sku_lookup)
            if sku_obj is not None:
                dedup_key = f"id:{sku_obj.id}"
            else:
                norm_canon = _normalize_opname_text(row["canonical_name"])
                dedup_key = f"new:{norm_canon}"
            # Simpan yang punya angka closing atau mutasi lebih dulu
            prev_row = dedup_day.get(dedup_key)
            if prev_row is None or (
                prev_row["closing_physical_qty"] is None and row["closing_physical_qty"] is not None
            ):
                dedup_day[dedup_key] = {**row, "_sku": sku_obj}

        resolved_entries: list[tuple[StorefrontSku | None, dict[str, Any]]] = []
        for entry in dedup_day.values():
            sku_obj = entry["_sku"]
            if sku_obj is None:
                norm_canon = _normalize_opname_text(entry["canonical_name"])
                if create_missing_skus:
                    if not dry_run:
                        max_sort += 1
                        menu_obj, parent_menu_id = await _resolve_or_create_menu_for_sku(
                            db,
                            sku_name=entry["canonical_name"],
                            sku_code=None,
                            category=entry["category"],
                            parent_group=entry["parent_group"],
                            unit=entry["unit"],
                            default_price=Decimal("0"),
                            is_active=False,
                            is_seasonal_variant=bool(entry["is_seasonal_variant"]),
                        )
                        sku_obj = StorefrontSku(
                            code=None,
                            name=entry["canonical_name"],
                            normalized_key=normalize_sku_key(entry["canonical_name"]),
                            category=entry["category"],
                            parent_group=entry["parent_group"],
                            unit=entry["unit"],
                            menu_product_id=menu_obj.id,
                            parent_menu_id=parent_menu_id,
                            is_seasonal_variant=entry["is_seasonal_variant"],
                            default_price=Decimal("0"),
                            is_active=False,
                            sort_order=max_sort,
                            notes=f"Arsip otomatis dari impor {display_source}",
                        )
                        db.add(sku_obj)
                        await db.flush()
                        sku_lookup[normalize_sku_key(sku_obj.name)] = sku_obj
                        sku_lookup[_normalize_opname_text(sku_obj.name)] = sku_obj
                        created_skus.append(sku_obj.name)
                    else:
                        if norm_canon not in planned_created_keys:
                            planned_created_keys.add(norm_canon)
                            created_skus.append(entry["canonical_name"])
                else:
                    unmatched_items.add(entry["canonical_name"])
                    continue

            # Hanya masukkan SKU jika punya nilai closing atau mutasi, atau SKU aktif
            if (
                entry["closing_physical_qty"] is not None
                or entry["has_movement"]
                or (sku_obj is not None and sku_obj.is_active)
            ):
                resolved_entries.append((sku_obj, entry))

        if not resolved_entries:
            continue

        counted_entries = sum(1 for _, e in resolved_entries if e["closing_physical_qty"] is not None)
        is_partial_today = d_obj >= today and counted_entries < max(1, int(len(resolved_entries) * 0.7))
        target_status = "draft" if is_partial_today else "submitted"

        if existing_sess:
            updated_sessions += 1
        else:
            inserted_sessions += 1
        total_lines += len(resolved_entries)

        if dry_run:
            for sku_obj, entry in resolved_entries:
                if sku_obj and entry["closing_physical_qty"] is not None:
                    prior_closings[sku_obj.id] = entry["closing_physical_qty"]
            continue

        if existing_sess is None:
            session = StorefrontOpnameSession(
                opname_date=d_obj,
                status=target_status,
                is_historical_backfill=True,
                performed_by="Import Sheet",
                actor=actor,
                submitted_at=now_utc if target_status == "submitted" else None,
                notes=f"Import historis dari {display_source}",
            )
            db.add(session)
            await db.flush()
            existing_lines_map: dict[int, StorefrontOpnameLine] = {}
        else:
            session = existing_sess
            session.status = target_status
            session.is_historical_backfill = True
            session.actor = actor
            if target_status == "submitted":
                session.submitted_at = now_utc
            session.notes = f"Import historis dari {display_source}"
            existing_lines_map = {ln.sku_id: ln for ln in session.lines}

        for sku_obj, entry in resolved_entries:
            if sku_obj is None:
                continue
            opening_qty = prior_closings.get(sku_obj.id, entry["opening_month_qty"])
            in_qty = entry["in_qty"]
            ret_qty = entry["return_qty"]
            out_qty = entry["out_qty"]
            closing_qty = entry["closing_physical_qty"]
            expected_qty = opening_qty + in_qty - ret_qty - out_qty
            variance_qty = (closing_qty - expected_qty) if closing_qty is not None else Decimal("0")

            ln = existing_lines_map.get(sku_obj.id)
            if ln is None:
                ln = StorefrontOpnameLine(
                    session_id=session.id,
                    opname_date=d_obj,
                    sku_id=sku_obj.id,
                    sku_name_snapshot=sku_obj.name,
                    category_snapshot=sku_obj.category,
                    unit_snapshot=sku_obj.unit,
                )
                db.add(ln)
            else:
                ln.sku_name_snapshot = sku_obj.name
                ln.category_snapshot = sku_obj.category
                ln.unit_snapshot = sku_obj.unit

            ln.opening_qty = opening_qty
            ln.in_qty = in_qty
            ln.return_qty = ret_qty
            ln.return_reason = None
            ln.out_qty = out_qty
            ln.expected_qty = expected_qty
            ln.closing_physical_qty = closing_qty
            ln.variance_qty = variance_qty
            ln.is_counted = closing_qty is not None
            ln.is_anomaly_confirmed = closing_qty is not None
            ln.notes = None

            if closing_qty is not None:
                prior_closings[sku_obj.id] = closing_qty

        await db.flush()

    if not dry_run and (inserted_sessions > 0 or updated_sessions > 0):
        await record_expense_log(
            db,
            expense_id=None,
            action="OPNAME_IMPORT",
            actor=actor,
            entity_type="storefront_opname",
            entity_id=None,
            details={
                "source": display_source,
                "months_processed": parsed["months_processed"],
                "inserted_sessions": inserted_sessions,
                "updated_sessions": updated_sessions,
                "total_lines": total_lines,
                "created_skus_count": len(created_skus),
            },
        )
        await db.flush()

    sample_dates = (
        [d.isoformat() for d in target_dates]
        if len(target_dates) <= 10
        else [d.isoformat() for d in target_dates[:5]]
        + ["..."]
        + [d.isoformat() for d in target_dates[-5:]]
    )

    return {
        "dry_run": dry_run,
        "months_processed": parsed["months_processed"],
        "total_parsed_rows": len(rows),
        "date_count": len(target_dates),
        "inserted_sessions": inserted_sessions,
        "updated_sessions": updated_sessions,
        "skipped_existing_dates": skipped_existing_dates,
        "skipped_locked_dates": skipped_locked_dates,
        "total_lines": total_lines,
        "created_skus": created_skus,
        "unmatched_items": sorted(unmatched_items),
        "warnings": warnings,
        "sample_dates": sample_dates,
    }


async def import_storefront_opname_bytes(
    db: AsyncSession,
    content: bytes,
    *,
    source_name: str,
    dry_run: bool = True,
    months: list[str] | None = None,
    overwrite_existing: bool = False,
    create_missing_skus: bool = True,
    actor: str = "import:opname_excel",
) -> dict[str, Any]:
    """Impor workbook opname etalase dari bytes (.xlsx upload atau Google Sheet export)."""
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
            tmp.write(content)
            tmp_path = Path(tmp.name)
        return await import_storefront_opname_file(
            db,
            tmp_path,
            dry_run=dry_run,
            months=months,
            overwrite_existing=overwrite_existing,
            create_missing_skus=create_missing_skus,
            source_name=source_name,
            actor=actor,
        )
    finally:
        if tmp_path and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
