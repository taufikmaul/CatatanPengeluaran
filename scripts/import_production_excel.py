#!/usr/bin/env python3
"""
scripts/import_production_excel.py - Impor data historis produksi dari file Excel ke database.

Pemakaian:
    python scripts/import_production_excel.py path/to/produksi.xlsx --dry-run
    python scripts/import_production_excel.py path/to/produksi.xlsx --year 2026 --month 11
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
    from app.services.production_excel_import_service import import_production_excel_file

    excel_path = Path(args.file)
    if not excel_path.is_file():
        print(f"File tidak ditemukan: {excel_path}", file=sys.stderr)
        return 1

    async with AsyncSessionLocal() as db:
        res = await import_production_excel_file(
            db,
            excel_path,
            dry_run=args.dry_run,
            year=args.year,
            month=args.month,
            actor="import:excel_cli",
        )
        if not args.dry_run:
            await db.commit()

    mode_lbl = "DRY RUN" if res["dry_run"] else "IMPORT SELESAI"
    print(f"[{mode_lbl}]")
    print(f"  Baris terbaca     : {res['total_parsed_rows']}")
    print(f"  Batch baru        : {res['inserted_batches']}")
    print(f"  Entri baru        : {res['inserted_entries']}")
    print(f"  Duplikat dilewati : {res['skipped_duplicates']}")
    if res["warnings"]:
        print(f"  Peringatan sel    : {len(res['warnings'])}")
        for w in res["warnings"][:10]:
            print(f"    - {w}")
    if res["unmapped_products"]:
        print(f"  Produk belum map  : {', '.join(res['unmapped_products'][:10])}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Impor Excel Catatan Produksi historis ke database.")
    parser.add_argument("file", help="Path ke file .xlsx produksi")
    parser.add_argument("--dry-run", action="store_true", help="Simulasi tanpa menulis ke database")
    parser.add_argument("--year", type=int, default=None, help="Override tahun 4 digit (opsional)")
    parser.add_argument("--month", type=int, default=None, help="Override bulan 1-12 (opsional)")
    args = parser.parse_args()
    return asyncio.run(_run(args))


if __name__ == "__main__":
    raise SystemExit(main())
