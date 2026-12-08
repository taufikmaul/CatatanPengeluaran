# PRD & Implementation Plan (MVP): Opname Etalase Harian Smartphone (Historycake)

**Dokumen:** Lean MVP Plan (Fase 1 dari [`prd-opname-etalase-harian.md`](./prd-opname-etalase-harian.md))  
**Target Codebase:** `CatatanPengeluaran` (FastAPI + PostgreSQL/Alembic + Telegram Client/Scheduler + React/TypeScript)  
**Baseline Katalog:** 47 SKU aktif dari tab `Des` 2026 Google Sheets `STOCK PRODUK HISTORYCAKE 2025`  
**Status:** Menunggu Konfirmasi Implementasi  
**Tanggal:** 2026-12-08  

---

## 1. Ringkasan MVP & Batasan Scope

MVP ini berfokus menggantikan input harian Google Sheets 200+ kolom dengan **1 layar mobile-first `/opname-etalase`** yang cepat, aman dari typo, dan memutus rantai akumulasi selisih palsu.

### Masuk MVP (Fase 1)
1. **Skema DB permanen sejak hari ke-1** (`storefront_skus`, `storefront_opname_sessions`, `storefront_opname_lines`) + migrasi Alembic di atas `5774e5aecd9a`.
2. **Seeder awal 47 SKU aktif tab `Des` 2026** (8 kategori: `Dessert Box Mini`, `Soft Cookies`, `Cake Ready`, `Petite Cake`, `Fudgy Brownie`, `Baked Cheese Cake`, `Mille Crepes`, `Dubai`) + endpoint tambah & toggle aktif/nonaktif SKU.
3. **Alur opname closing malam 1 layar di HP (`/opname-etalase`)**:
   - `opening_qty` otomatis diambil dari **`closing_physical_qty`** sesi `submitted` terakhir sebelum tanggal `D` (bukan `expected_qty`).
   - `Masuk`, `Retur` (+ alasan opsional), `Keluar`, dan `Closing Fisik` diinput staf via HP dengan **kartu ringkas vertikal** (`+ Masuk / Retur` collapsible agar tampilan default hanya fokus pada `Awal`, `Keluar`, `Closing Fisik`, dan tombol 1-tap `Sesuai`).
   - `closing_physical_qty` default `null` (membedakan *belum dihitung* vs *stok 0*).
   - Auto-save draft di `localStorage` + guardrail konfirmasi anomali (`|variance| >= 5` dan `> 30%` dari `max(expected, 1)`).
   - Riwayat sesi opname harian (filter tanggal & filter item berselisih/retur) + audit trail ke `ExpenseLog`.
4. **Telegram Closing Summary & Cutoff Reminder**: kirim ringkasan closing (fokus item retur/selisih) saat submit dan pengingat harian jika belum ada sesi `submitted` sampai jam cutoff (`21:00` WIB).

### Ditunda ke Fase 2 (Out of Scope MVP)
- Auto-prefill `Masuk` dari `ProductionEntry` dan hybrid `Keluar` dari `IncomingTransactionItem` (menunggu sinkronisasi penuh nama SKU/POS).
- Hierarki manajemen tema musiman `Cake Ready` multi-level penuh (di MVP cukup tambah/nonaktifkan item varian di kategori `Cake Ready`).
- Endpoint `quick-movement` siang terpisah, `reopen`/`recalculate_opening_chain` berantai otomatis, dashboard tahunan penuh pengganti tab `DASHBOARD`, export CSV tahunan, dan skrip import backfill Excel `Jan`–`Des` 2026 (`scripts/import_opname_excel.py`).
- Tab `PettyCash` & `Sheet33` (tetap diabaikan).

---

## 2. Pattern Grounding (Konvensi Codebase)

| Kategori | Sumber Acuan | Pola yang Diikuti |
|---|---|---|
| **Naming & Models** | `app/models/production.py`, `app/models/__init__.py` | Model SQLAlchemy `Mapped[...]`, `server_default=text(...)`, index eksplisit, export di `app/models/__init__.py`. |
| **Migration** | `alembic/versions/20261208_0956_5774e5aecd9a_*.py` | `down_revision = '5774e5aecd9a'`, mendukung `upgrade()` dan `downgrade()` bersih di PostgreSQL & SQLite. |
| **Service & Audit** | `app/services/production_service.py:L28,L435` | `Decimal` helper `_to_dec`, transaksi DB atomik, audit ke `await record_expense_log(...)`. |
| **API, RBAC & CSRF** | `app/api/deps.py`, `app/api/router.py`, `app/api/schemas.py` | Router `/api/v1/opname-etalase`, `require_roles("admin", "admin_input", "staff", "warehouse")` + CSRF cookie/origin verification. |
| **Telegram & Scheduler** | `app/bot/telegram_client.py:L66`, `app/scheduler/jobs.py:L263-L325` | `tg.send_message(chat_id, msg, thread_id, reply_markup=..., parse_mode=None)` dan cron `Asia/Jakarta` di `setup_scheduler()`. |
| **Frontend UI** | `frontend/src/components/production/ProductionTab.tsx`, `DESIGN.md` | Sub-tab switcher, token `--ledger-*` & `#0F6B4E`, tap target `min-h-11`, Loading/Empty/Error states, registrasi di `App.tsx`, `dashboard-sidebar.tsx`, `dashboard-header.tsx`. |
| **Testing** | `pytest.ini`, `tests/test_production_service.py` | `pytest` (`asyncio_mode = auto`) memakai fixture `db` & `client`; validasi frontend via `npm run build` (`tsc && vite build`). |

---

## 3. Implementation Steps (4 Langkah MVP)

## Step 1: Model Database, Migrasi Alembic & Seeder 47 SKU Aktif
Buat model `StorefrontSku`, `StorefrontOpnameSession`, dan `StorefrontOpnameLine` di `app/models/storefront_opname.py`, daftarkan di `app/models/__init__.py`, buat migrasi Alembic (`down_revision = '5774e5aecd9a'`), dan tambahkan fungsi idempoten `ensure_default_storefront_skus` di `app/services/storefront_opname_service.py` untuk 47 SKU baseline tab `Des` 2026 (normalisasi spasi/typo, `Mille Crepes` dalam `slice`, sisanya `pcs`) beserta unit test model & seeder. Out of scope: relasi auto-sync `MenuProduct` dan UI frontend.

## Step 2: Service Layer Opname Harian, Carryover Fisik & REST API MVP
Implementasikan di `app/services/storefront_opname_service.py` fungsi `get_daily_opname(db, opname_date)` (membuat/mengambil sesi draft + mengisi `opening_qty` dari `closing_physical_qty` sesi `submitted`/`locked` terakhir sebelumnya), `submit_daily_opname(db, payload, actor)` (validasi qty `>= 0`, hitung `expected_qty` & `variance_qty`, tolak `HTTP 422` bila anomali ekstrem `|variance| >= 5` & `> 30%` belum dikonfirmasi, simpan atomik & catat `record_expense_log`), `list_opname_history`, dan CRUD ringkas SKU (`create_sku`, `toggle_sku_active`). Buat router `app/api/storefront_opname.py` (`GET /daily`, `POST /daily/submit`, `GET /history`, `GET /skus`, `POST /skus`, `PATCH /skus/{id}/toggle`), schema Pydantic di `app/api/schemas.py`, daftarkan di `app/api/router.py` dengan `require_roles` dari `app/api/deps.py`, serta unit test service & RBAC API. Out of scope: endpoint `reopen`/`recalculate_opening_chain` dan auto-prefill POS/Produksi.

## Step 3: Notifikasi Ringkasan Closing & Pengingat Harian Telegram
Tambahkan pengaturan opsional `opname_chat_id`, `opname_thread_ids`, `opname_reminder_enabled`, dan `opname_reminder_hour` (default `21`) di `app/config.py`, `app/api/config.py`, `app/api/schemas.py`, dan `app/services/system_setting_service.py`. Tambahkan formatter & pengirim ringkasan closing via `app/bot/telegram_client.py` (memicu kirim saat submit pertama atau perubahan closing, menampilkan total & daftar item retur/berselisih saja + tombol buka `/opname-etalase`) serta `job_send_daily_opname_reminder` di `app/scheduler/jobs.py` dengan test mock Telegram/scheduler. Out of scope: input interaktif opname via chat Telegram.

## Step 4: Halaman Mobile-First `/opname-etalase`, Riwayat Harian & Verifikasi End-to-End
Tambahkan tipe TypeScript di `frontend/src/types/index.ts`, API client di `frontend/src/lib/api.ts`, komponen `frontend/src/components/opname/StorefrontOpnameTab.tsx` (filter chip 8 kategori, search, toggle sembunyikan item stok & mutasi `0`, kartu vertikal dengan `Awal` + `+ Masuk/Retur` collapsible + `Keluar` + `Closing Fisik` `inputmode="numeric"` stepper `44px` + 1-tap `Sesuai`, draft `localStorage`, modal konfirmasi anomali, sub-tab Riwayat Harian & Kelola SKU sederhana), serta daftarkan rute `/opname-etalase` di `App.tsx`, `dashboard-sidebar.tsx`, dan `dashboard-header.tsx` sesuai `DESIGN.md` dan Anti-Slop Mode `during`. Jalankan `.venv/bin/pytest` dan `cd frontend && npm run build`, lalu verifikasi tampilan pada viewport mobile (`375x812`) dan desktop. Out of scope: dashboard tahunan, export CSV, dan import Excel 2026.

---

## 4. Risiko & Mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Staf salah edit hari kemarin setelah sesi hari ini dibuka | `opening_qty` hari ini tidak cocok dengan fisik baru | Di MVP, kunci sesi kemarin yang sudah disubmit kecuali koreksi terakhir sebelum sesi baru dibuat; koreksi hari lama masuk daftar manual admin atau Fase 2 `recalculate_opening_chain`. |
| Mismatch nama item Google Sheet vs kebiasaan kasir (`Dubai mini`, `Chcoco`, `Canthily`) | Kebingungan pencarian di HP | Normalisasi nama baku saat seeding 47 SKU dan tampilkan nama kategori jelas pada chip & sub-label kartu. |
| Koneksi HP lemah di area chiller/etalase saat malam | Hitungan hilang saat submit/refresh | Simpan seluruh input ke `localStorage` (`opname_draft_YYYY-MM-DD`) setiap ketukan angka, baru hapus saat `POST /daily/submit` sukses. |
| Default `0` bikin item terlewat terlihat seperti stok habis | Selisih palsu tidak terdeteksi | Set `closing_physical_qty` default `null` (`Belum dihitung`), tampilkan counter `X / Y item selesai`, dan wajibkan seluruh item yang tampil terisi atau di-tap `Sesuai` sebelum submit. |

---

## 5. Perintah Validasi & Estimasi Kompleksitas

- **Kompleksitas MVP:** **Medium-Low** (4 langkah terisolasi, tidak menyentuh modul Akuntansi/Kas/POS yang sudah berjalan).
- **Validasi pasca-implementasi:**
  ```bash
  .venv/bin/alembic upgrade head
  .venv/bin/pytest tests/test_storefront_opname.py
  .venv/bin/pytest
  cd frontend && npm run build
  ```
