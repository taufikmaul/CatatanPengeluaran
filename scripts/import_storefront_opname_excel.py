#!/usr/bin/env python3
"""
scripts/import_storefront_opname_excel.py - Impor histori Opname Etalase dari file Excel (.xlsx).

Pemakaian:
    python scripts/import_storefront_opname_excel.py path/to/opname.xlsx --dry-run
    python scripts/import_storefront_opname_excel.py path/to/opname.xlsx --months Des
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from import_common import load_env  # noqa: E402


async def _run(args: argparse.Namespace) -> int:
    load_env()
    from app.database.connection import AsyncSessionLocal
    from app.services.storefront_opname_import_service import import_storefront_opname_file

    excel_path = Path(args.file)
    if not excel_path.is_file():
        print(f"File tidak ditemukan: {excel_path}", file=sys.stderr)
        return 1

    months = [m.strip() for m in args.months.split(",") if m.strip()] if args.months else None

    async with AsyncSessionLocal() as db:
        res = await import_storefront_opname_file(
            db,
            excel_path,
            dry_run=args.dry_run,
            months=months,
            overwrite_existing=args.overwrite,
            create_missing_skus=True,
            actor="import:opname_excel_cli",
        )
        if not args.dry_run:
            await db.commit()

    mode_lbl = "DRY RUN" if res["dry_run"] else "IMPORT SELESAI"
    print(f"[{mode_lbl}]")
    print(f"  Tab diproses       : {', '.join(res['months_processed'])}")
    print(f"  Total baris        : {res['total_parsed_rows']}")
    print(f"  Jumlah tanggal     : {res['date_count']}")
    print(f"  Sesi baru          : {res['inserted_sessions']}")
    print(f"  Sesi diperbarui    : {res['updated_sessions']}")
    print(f"  Tanggal dilewati   : {len(res['skipped_existing_dates'])}")
    print(f"  Total baris opname : {res['total_lines']}")
    print(f"  SKU arsip dibuat   : {len(res['created_skus'])}")
    if res["warnings"]:
        print(f"  Peringatan sel     : {len(res['warnings'])}")
        for w in res["warnings"][:10]:
            print(f"    - {w}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Impor Excel Opname Etalase ke database.")
    parser.add_argument("file", help="Path ke file .xlsx opname etalase")
    parser.add_argument("--dry-run", action="store_true", help="Simulasi tanpa menulis ke database")
    parser.add_argument("--months", type=str, default=None, help="Filter tab bulan dipisah koma, mis. Nov,Des")
    parser.add_argument("--overwrite", action="store_true", help="Timpa tanggal yang sudah tersubmit (kecuali locked)")
    args = parser.parse_args()
    return asyncio.run(_run(args))


if __name__ == "__main__":
    raise SystemExit(main())
