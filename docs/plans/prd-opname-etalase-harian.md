# PRD: Sistem Opname Etalase Harian Smartphone & Rekonsiliasi Produk Jadi (Historycake)

**Dokumen:** Product Requirements Document (PRD)  
**Target Codebase:** `CatatanPengeluaran` (Backend FastAPI + PostgreSQL/Alembic + Telegram Client/Scheduler + Frontend React/TypeScript Mobile-First UI)  
**Sumber Audit:** Workbook Google Sheets `STOCK PRODUK HISTORYCAKE 2025` (data aktual Jan–Des 2026)  
**Status:** Siap Implementasi & Orchestration  
**Tanggal:** 2026-12-08  

---

## Introduction / Overview

Saat ini pencatatan stok masuk, retur, penjualan keluar, dan opname fisik closing harian produk jadi di etalase Historycake masih dilakukan secara manual pada Google Sheets (`DASHBOARD`, `PettyCash`, `Jan`–`Des`, dan `Sheet33`). Dari hasil audit menyeluruh terhadap seluruh 15 tab workbook (46–50 SKU aktif/bulan pada periode `2026-01-01` s/d `2026-12-07`), ditemukan lima masalah struktural utama:

1. **Matriks horizontal 200+ kolom tidak layak dioperasikan lewat smartphone:** Setiap tab bulanan memiliki `66–71` baris × `200–202` kolom (`31` blok harian × `6` kolom: `MASUK`, `RETUR`, `KELUAR`, `SISA`, `CLOSING`, `SELISIH`). Mengisi stok tanggal berjalan dari HP mengharuskan scroll horizontal jauh dan sangat rawan salah baris/kolom.
2. **Rantai `SISA` tidak me-reset ke `CLOSING` fisik:** Formula hari ke-3 s/d ke-31 selalu menghitung `SISA = SISA_kemarin + MASUK - KELUAR - RETUR`, bukan dari `CLOSING` fisik kemarin. Akibatnya satu kesalahan input (mis. di `Jan` tgl 25 `Belgian Choco`: `CLOSING` diketik `7` padahal `SISA = 86` -> `SELISIH = -79`) terbawa terus sampai akhir bulan dan memicu **270–698 kejadian selisih harian per bulan** serta `SISA` negatif berulang (`62` kali di `Agt`, `119` kali di `Sept`).
3. **Kerusakan formula & inkonsistensi antar-bulan:**
   - Day 1 `Jan` dan `Nov–Des` menukar urutan kolom `H`/`I` (`CLOSING`/`SISA`), bahkan di `Nov`–`Des` kolom `I` (`SISA`) berisi angka hardcode bukan formula.
   - Salah referensi silang akibat copy-paste (`Jan!N8`, `Feb!H34`, `Mei!BJ41`, `Sept!N49/N50`, `Okt!H9/H64`), baris tanpa formula (`Nov` baris `65` `Dubai Chewy Milky`), template 31 hari meluber tanggalnya pada bulan 28/30 hari (`Feb` s/d `2026-03-03`), serta rumus rekap `GK`/`GN` dan baris `TOTAL` bawah yang bergeser.
4. **Katalog `Cake Ready` berganti nama tema tiap bulan sehingga `DASHBOARD` rusak (`#N/A`):**
   - Sub-baris `Cake Ready` (baris `20–45`) mengubah nama tema musiman setiap bulan (mis. `Eid series`, `OKT Kalendar`, `Blue Desember`).
   - Named ranges `Jan`–`Sept` terpotong di baris `59` (`$A$1:$GN$59`), beberapa formula `SUM` di `DASHBOARD` salah rentang (`Fudgy Brownie` `AG25` dan `Dubai` `U42:AG42`/`AI42`), SKU yang dihapus (`Lotus Biscoff Cookies`) menghasilkan `#N/A`, dan SKU baru (`Fudgy Brownie Pistachio`) tidak muncul di dashboard.
5. **Terputus dari ekosistem `CatatanPengeluaran`:** Sistem ini sudah memiliki katalog [`MenuProduct`](../../app/models/menu_product.py), catatan produksi dapur [`ProductionBatch`](../../app/models/production.py) / [`ProductionEntry`](../../app/models/production.py) (`cake_ready`, `batch_pastry`), penjualan POS [`IncomingTransaction`](../../app/models/incoming_transaction.py) / [`IncomingTransactionItem`](../../app/models/incoming_transaction.py), [`InventoryOpname`](../../app/models/inventory_opname.py), serta bot Telegram & scheduler ([`app/scheduler/jobs.py`](../../app/scheduler/jobs.py)).

Fitur **Opname Etalase Harian Smartphone** menggantikan tab `DASHBOARD` dan `Jan`–`Des` dengan alur input mobile-first di rute `/opname-etalase`: staf cukup mengetik/tap dari daftar vertikal per kategori, angka `Masuk` otomatis di-prefill dari [`ProductionEntry`](../../app/models/production.py), angka `Keluar` di-prefill secara hybrid dari POS [`IncomingTransactionItem`](../../app/models/incoming_transaction.py) (tetap dapat diisi/diubah manual), rantai saldo hari berikutnya otomatis dimulai dari **`Closing Fisik` terakhir**, dan ringkasan closing dikirim ke Telegram.

---

## Goals

- Menggantikan 100% input opname harian pada Google Sheets `Jan`–`Des` dan `DASHBOARD` dengan antarmuka **Mobile-First Web** (`/opname-etalase`) yang dapat diselesaikan staf dalam waktu **< 2 menit** per closing malam.
- Memperbaiki logika rantai stok agar **`Stok Awal` hari berikutnya selalu berasal dari `Closing Fisik` valid terakhir** (bukan `Sisa` teoritis), sehingga selisih terisolasi di hari kejadian dan tidak menumpuk.
- Mengakomodasi varian **`Cake Ready` di level `Jenis x Varian/Tema Aktif`** dengan pengelompokan ke induk jenisnya (`parent_menu_id`), sehingga tema musiman dapat diaktifkan/diarsipkan tiap bulan tanpa memutus riwayat atau menimbulkan `#N/A`.
- Menghubungkan **`Masuk` dengan output produksi dapur** (`ProductionEntry`) dan **`Keluar` secara hybrid dengan penjualan POS** (`IncomingTransactionItem`), lengkap dengan pelacakan nilai prefill vs nilai manual.
- Mencegah typo ekstrem (seperti `86 -> 7` atau `133 -> 1130`) melalui validasi anomali sebelum submit serta auto-save draft lokal di HP.
- Mengirim ringkasan closing harian dan pengingat cutoff via Telegram serta menyediakan skrip migrasi historis Jan–Des 2026 (`is_historical_backfill = true`).

---

## User Stories

### US-001: Skema Database Opname Etalase, Katalog SKU & Migrasi Alembic
**Description:** As a developer, I want normalized PostgreSQL tables for storefront SKUs, daily opname sessions, and opname line items with Alembic migrations so daily stock movements and historical snapshots are stored deterministically without 200-column drift.

**Acceptance Criteria:**
- [ ] Tabel `storefront_skus`, `storefront_opname_sessions`, dan `storefront_opname_lines` dibuat melalui migrasi Alembic resmi (`alembic upgrade head` dan `alembic downgrade -1` berjalan bersih).
- [ ] `storefront_skus` menyimpan `parent_menu_id` dan `menu_product_id` (FK ke `menu_products.id`), `category`, `unit`, `is_seasonal_variant`, `is_active`, `default_price`, dan `sort_order`.
- [ ] `storefront_opname_lines` menyimpan `opening_qty`, `in_qty`, `in_prefill_qty`, `return_qty`, `return_reason`, `out_qty`, `out_prefill_qty`, `expected_qty`, `closing_physical_qty`, `variance_qty`, dan constraint unik `(session_id, sku_id)`.
- [ ] Seluruh model memiliki type hints lengkap dan indeks pada `opname_date`, `sku_id`, dan `category`.
- [ ] Unit test `pytest` untuk pembuatan model, constraint unik, dan migrasi lulus.

### US-002: Sinkronisasi Katalog Produk Jadi & Manajemen Tema Bulanan `Cake Ready`
**Description:** As an Admin, I want to manage storefront SKUs including missing sheet categories (`Mille Crepes`, `Dubai`, `Fudgy Brownie Pistachio`) and activate/archive monthly `Cake Ready` decorative themes under stable parent types so seasonal changes never break monthly/annual reports.

**Acceptance Criteria:**
- [ ] Seeder/sync katalog menyertakan seluruh kategori sheet: `Dessert Box Mini`, `Soft Cookies`, `Cake Ready` (induk + varian/tema), `Petite Cake`, `Fudgy Brownie` (termasuk `Pistachio`), `Baked Cheese Cake`, `Mille Crepes` (`slice`), dan `Dubai`.
- [ ] Setiap varian tema `Cake Ready` (mis. `Short Mini Cake - Belgian Choco (Short Gold)`) terhubung ke induknya (`Short Mini Cake` pada `MenuProduct` / parent SKU) untuk agregasi harga dan dashboard.
- [ ] Admin dapat menambah varian tema baru, menonaktifkan (`archive`) tema bulan lalu, dan menyalin susunan tema bulan sebelumnya tanpa menghapus atau mengubah data opname historis.
- [ ] Nama produk dinormalisasi (tanpa trailing space) dan mendukung alias pencocokan untuk prefill POS/Produksi dan import Excel.

### US-003: Kalkulasi Carryover Fisik, Auto-Prefill Produksi/POS & Guardrail Anomali
**Description:** As a Storefront Staff or Admin, I want today's opening stock to carry forward from yesterday's physical closing, with `Masuk` prefilled from kitchen production and `Keluar` prefilled from POS (editable manually), so daily variance stays accurate and typos are caught before saving.

**Acceptance Criteria:**
- [ ] `opening_qty` sesi tanggal `D` otomatis diambil dari `closing_physical_qty` sesi `submitted`/`locked` terakhir sebelum tanggal `D` (atau `0` jika belum ada sesi sebelumnya sebelum cutover).
- [ ] Endpoint inisialisasi/prefill harian mengisi `in_prefill_qty` dari agregasi `ProductionEntry.qty_good` (`cake_ready` & `batch_pastry`) pada tanggal `D`, dengan pemetaan langsung (`menu_product_id`) atau rollup ke induk `Cake Ready` (`parent_menu_id`).
- [ ] Endpoint inisialisasi/prefill harian mengisi `out_prefill_qty` dari agregasi `IncomingTransactionItem.qty` (`status` bukan `void`/`cancelled`) pada tanggal `D` berdasarkan pencocokan SKU/nama produk yang terpetakan, dan tetap mengizinkan staf mengubah `out_qty` manual (hybrid).
- [ ] Sistem menghitung `expected_qty = opening_qty + in_qty - return_qty - out_qty` dan `variance_qty = closing_physical_qty - expected_qty` di backend (tidak mengandalkan kalkulasi client saja).
- [ ] Jika ditemukan item dengan selisih besar (`|variance_qty| >= 5` dan `|variance_qty| > 30%` dari `max(expected_qty, 1)`) atau `closing_physical_qty < 0`, backend menolak submit final kecuali `is_anomaly_confirmed = true` (dengan catatan alasan), dan tetap mencatat audit trail di `ExpenseLog`.
- [ ] Jika sesi tanggal lama direvisi oleh `admin`/`admin_input`, sistem menyediakan aksi rekalkulasi berantai (`recalculate_opening_chain`) untuk tanggal setelahnya yang belum terkunci periode akuntansi.
- [ ] Unit test `pytest` memverifikasi carryover fisik, isolasi selisih harian, prefill produksi & POS hybrid, anomaly guard, dan revisi/recalculate.

### US-004: REST API Opname Etalase, RBAC & Pengaturan Integrasi
**Description:** As a developer and Admin, I want secure REST endpoints under `/api/v1/opname-etalase` following existing CSRF, cookie/token auth, and role-based access rules so storefront staff and owners only access authorized actions.

**Acceptance Criteria:**
- [ ] Router baru `app/api/storefront_opname.py` didaftarkan pada [`app/api/router.py`](../../app/api/router.py) dengan prefix `/api/v1/opname-etalase`.
- [ ] Menggunakan `require_roles(...)` dan proteksi CSRF dari [`app/api/deps.py`](../../app/api/deps.py):
  - `staff`, `warehouse`, `admin_input`, `admin`: `GET /daily`, `POST /daily/save-draft`, `POST /daily/submit`, `POST /daily/quick-movement`, `GET /skus`.
  - `admin_input`, `admin`: `POST /daily/reopen`, `POST /skus` (aktivasi/arsip tema musiman), `POST /daily/recalculate`.
  - `admin`: `GET /dashboard`, `GET /dashboard/export`, `PUT /skus/{id}`, `POST /daily/lock`, akses nominal rupiah penuh.
- [ ] Semua response dan error mengikuti validasi Pydantic di `app/api/schemas.py` dengan pesan error Bahasa Indonesia yang jelas.
- [ ] Unit test API (`pytest`) memverifikasi autentikasi, otorisasi per peran (RBAC 403), idempotensi submit, dan validasi payload.

### US-005: Halaman Mobile-First Input Opname Harian (`/opname-etalase`)
**Description:** As a Storefront Staff using a smartphone at closing time, I want a clean vertical card-based opname screen grouped by category with numeric keypad, stepper buttons, 1-tap "Match Expected", offline draft backup, and typo warnings so I can complete closing count quickly with one hand.

**Acceptance Criteria:**
- [ ] Rute `/opname-etalase` ditambahkan di [`frontend/src/App.tsx`](../../frontend/src/App.tsx), [`dashboard-sidebar.tsx`](../../frontend/src/components/dashboard-01/dashboard-sidebar.tsx), dan [`dashboard-header.tsx`](../../frontend/src/components/dashboard-01/dashboard-header.tsx) untuk role `admin`, `admin_input`, `staff`, dan `warehouse`.
- [ ] Terdapat mode **Input Cepat Siang** (`+ Masuk` / `+ Retur` per SKU dengan alasan singkat) dan layar utama **Opname Closing Malam** per tanggal.
- [ ] Tersedia filter chip kategori (`Semua`, `Dessert Box Mini`, `Soft Cookies`, `Cake Ready`, `Petite Cake`, `Fudgy Brownie`, `Baked Cheese Cake`, `Mille Crepes`, `Dubai`), search bar, progress counter (`X / Y item selesai`), dan toggle **Sembunyikan Stok Kosong (0)**.
- [ ] Setiap kartu SKU menampilkan `Awal`, `Masuk` (dengan badge sumber produksi bila prefill), `Retur`, input `Keluar` (dengan badge `POS` bila prefill dan tombol reset ke POS), input `Closing Fisik` (`inputmode="numeric"`, stepper `-` / `+` min `44px`), tombol 1-tap **"Sesuai"**, dan badge live `Selisih`.
- [ ] Draft otomatis tersimpan di `localStorage` per tanggal (`opname_draft_YYYY-MM-DD`) agar tidak hilang bila koneksi terputus di ruang chiller/etalase, dan dibersihkan setelah submit berhasil.
- [ ] Jika ada item berselisih ekstrem, muncul modal konfirmasi sebelum submit final.
- [ ] Memenuhi [`DESIGN.md`](../../DESIGN.md) dan Anti-Slop Mode `during`: tersedia state Loading (skeleton), Empty (dengan CTA jelas), Error (dengan tombol coba lagi), kontras WCAG AA, tanpa horizontal overflow di viewport `360px`–`430px`.
- [ ] Verify in browser pada viewport mobile (`375x812`) dan desktop tanpa console error.

### US-006: Dashboard Rekap Opname & Ekspor CSV (Pengganti Tab `DASHBOARD` Excel)
**Description:** As an Owner, I want a reliable Storefront Opname Dashboard replacing the broken Excel `DASHBOARD` tab so I can monitor monthly/yearly `Masuk`, `Retur`, `Keluar`, `Sisa`, `Selisih`, and nominal inventory value across categories without `#N/A` or missing SKUs.

**Acceptance Criteria:**
- [ ] Tab `Rekap & Analitik` di halaman `/opname-etalase` (atau sub-tab khusus `admin` / `admin_input`) menampilkan selector metrik (`Total Stok Barang`, `Total Masuk`, `Total Retur`, `Total Keluar`, `Total Sisa`, `Total Selisih`) lintas bulan dalam tahun terpilih (mirip dropdown `C2` di Excel namun tanpa bug `#N/A` atau truncated range).
- [ ] Menampilkan ringkasan kartu KPI: total nilai persediaan akhir (khusus `admin`), total unit retur/waste bulan berjalan, total selisih harian terakumulasi vs net closing, dan daftar **Top Item Berselisih / Sering Retur**.
- [ ] Sub-varian `Cake Ready` teragregasi otomatis ke induk jenisnya (`Short Mini Cake`, `Lunch Box Cake`, `Tall Mini Cake`, `Medium Cake`, `Bouquet Flower Cake`, `Bogel Cake`) dengan kemampuan expand untuk melihat rincian per tema/rasa.
- [ ] Mendukung ekspor CSV UTF-8 terstruktur untuk laporan bulanan maupun log harian.
- [ ] Verify in browser pada desktop dan mobile.

### US-007: Notifikasi Ringkasan Harian & Pengingat Cutoff Telegram
**Description:** As an Owner and Store Supervisor, I want Telegram to receive a clean daily closing summary upon opname submission and send a cutoff reminder if closing opname has not been submitted so operational accountability stays consistent every night.

**Acceptance Criteria:**
- [ ] Pengaturan di `Settings` ([`app/config.py`](../../app/config.py)), [`app/api/config.py`](../../app/api/config.py), [`app/services/system_setting_service.py`](../../app/services/system_setting_service.py), dan UI Pengaturan mendukung: `opname_chat_id`, `opname_thread_ids`, `opname_reminder_enabled`, dan `opname_reminder_hour` (default `21` WIB).
- [ ] Saat `POST /api/v1/opname-etalase/daily/submit` sukses pertama kali untuk tanggal tersebut (atau saat re-submit eksplisit), backend mengirim pesan ringkasan ke Telegram via `app/bot/telegram_client.py`: tanggal, petugas, total masuk/retur/keluar/sisa, daftar item dengan `retur > 0` atau `variance != 0`, dan tombol link ke `/opname-etalase`.
- [ ] Scheduler job baru di [`app/scheduler/jobs.py`](../../app/scheduler/jobs.py) (`job_send_daily_opname_reminder`) memeriksa apakah ada sesi `submitted`/`locked` pada hari ini (`Asia/Jakarta`); jika belum ada sampai jam cutoff, mengirim 1 pesan pengingat ke target chat/thread dengan tombol buka `/opname-etalase`.
- [ ] Unit test `pytest` memverifikasi format pesan Telegram, guardrail idempotensi kirim notifikasi, dan eksekusi job reminder.

### US-008: Skrip Import Historis Google Sheets 2026 (`Jan`–`Des`)
**Description:** As an Admin, I want a safe idempotent import script for the 2026 Stock Produk Excel/Google Sheets export so historical monthly metrics appear in the new dashboard without corrupting live cutover stock balances.

**Acceptance Criteria:**
- [ ] Skrip `scripts/import_opname_excel.py` membaca tab `Jan`–`Des` dari file `.xlsx` hasil export Google Sheets, mendukung flag `--dry-run`, `--file`, `--months`, dan `--year` (default `2026`).
- [ ] Menangani seluruh anomali file eksisting yang teridentifikasi saat audit:
  - Membedakan urutan kolom `H`/`I` pada `Jan`, `Feb–Okt`, dan `Nov–Des` berdasarkan teks header `Row 3` (`SISA` vs `CLOSING`), bukan posisi kolom statis.
  - Menghentikan pembacaan kolom harian pada batas jumlah hari valid tiap bulan (mis. Feb=28, Apr/Jun/Sept/Nov=30) agar kolom overflow template 31 hari (`2026-03-01..03`, `2026-05-01`, dll.) tidak ikut terimpor sebagai transaksi palsu.
  - Melewati baris header/subtotal grup (`SATUAN = 'Total'`, baris `46` `Petite Cake`, baris `TOTAL`, baris placeholder kosong) dan menormalisasi typo/trailing space nama item (`Dubai mini` -> `Dubai Berry`, `Canthily` -> `Chantily`, dll.).
  - Mengimpor seluruh data historis dengan `is_historical_backfill = true` dan status `locked` agar tidak mengganggu `opening_qty` tanggal cutover operasional baru.
- [ ] Mengabaikan tab `PettyCash` dan `Sheet33` sepenuhnya.
- [ ] Idempoten saat dijalankan ulang (upsert berbasis `(opname_date, sku_id)` atau skip sesi backfill yang sudah ada kecuali `--force-overwrite`).
- [ ] Unit test `pytest` memverifikasi parsing header dinamis Day 1, pemotongan hari akhir bulan (Feb/Apr), dan idempotensi import ulang.

---

## Functional Requirements

### A. Katalog & Hierarki Produk Etalase
- **FR-1:** Sistem harus memisahkan entitas `storefront_skus` dari struktur baris tetap Excel, dengan field: `id`, `name`, `normalized_key`, `category` (`Dessert Box Mini` | `Soft Cookies` | `Cake Ready` | `Petite Cake` | `Fudgy Brownie` | `Baked Cheese Cake` | `Mille Crepes` | `Dubai`), `unit` (`pcs` | `slice`), `menu_product_id` (FK ke `menu_products.id`, nullable), `parent_menu_id` (FK ke `menu_products.id`, nullable), `is_seasonal_variant` (`bool`), `default_price` (`Numeric(15, 2)`), `is_active` (`bool`), dan `sort_order` (`int`).
- **FR-2:** Untuk kategori `Cake Ready`, setiap varian tema bulanan wajib merujuk ke induk jenisnya (`parent_menu_id` -> mis. `Short Mini Cake`, `Lunch Box Cake`, `Tall Mini Cake`, `Medium Cake`, `Bouquet Flower Cake`, `Bogel Cake`) agar dashboard tahunan tetap menyatu meski tema diaktifkan/diarsipkan tiap bulan.
- **FR-3:** Menonaktifkan (`is_active = false`) suatu SKU atau varian tema tidak boleh menghapus baris `storefront_opname_lines` historis yang sudah tersimpan.

### B. Logika Saldo Harian, Hybrid POS & Prefill Produksi
- **FR-4:** Untuk setiap tanggal `D` yang belum memiliki sesi `submitted`/`locked`, `opening_qty` setiap SKU wajib diambil secara deterministik dari `closing_physical_qty` pada sesi berstatus `submitted` atau `locked` paling akhir sebelum tanggal `D` (mengabaikan sesi `draft`). Jika belum ada sesi sebelumnya, `opening_qty = 0` (atau nilai saldo awal cutover yang diinput staf pada hari pertama).
- **FR-5:** Nilai `in_prefill_qty` untuk tanggal `D` harus dihitung dari jumlah `ProductionEntry.qty_good` pada `production_date == D` dengan `stream_type IN ('cake_ready', 'batch_pastry')`:
  - Jika `storefront_skus.menu_product_id` cocok langsung dengan `ProductionEntry.menu_product_id`, gunakan nilai tersebut.
  - Untuk varian tema `Cake Ready` yang belum memiliki `menu_product_id` spesifik di produksi, tampilkan prefill di level induk/base atau berikan indikator informasi referensi masuk dari produksi induk pada tanggal `D` agar tidak terjadi double-counting antar-varian.
- **FR-6:** Nilai `out_prefill_qty` untuk tanggal `D` harus dihitung dari jumlah `IncomingTransactionItem.qty` dengan `transaction_date == D` dan `status NOT IN ('void', 'cancelled')`:
  - Saat membuat atau menyegarkan draft tanggal `D`, jika pengguna belum mengubah `out_qty` secara manual, sistem mengisi `out_qty = out_prefill_qty` (mode hybrid); pengguna tetap dapat mengubah `out_qty` kapan saja sebelum submit, dan sistem menyimpan `out_prefill_qty` sebagai pembanding.
- **FR-7:** Kalkulasi setiap baris wajib selalu mengikuti rumus tunggal yang konsisten di seluruh tanggal (termasuk hari ke-1 setiap bulan):
  - `expected_qty = opening_qty + in_qty - return_qty - out_qty`
  - `variance_qty = closing_physical_qty - expected_qty` (bila `closing_physical_qty` diisi; positif = lebih fisik, negatif = kurang fisik).
- **FR-8:** Seluruh kuantitas input (`in_qty`, `return_qty`, `out_qty`, `closing_physical_qty`) wajib bertipe non-negatif (`>= 0`).
- **FR-9:** Apabila terdapat perubahan pada sesi tanggal `D` setelah sesi `D+1..N` sudah dibuat (`reopen` + `submit` ulang oleh `admin`/`admin_input`), backend wajib menyediakan dan menjalankan `recalculate_opening_chain(from_date=D)` untuk memperbarui `opening_qty`, `expected_qty`, dan `variance_qty` sesi berikutnya yang tidak berada dalam periode akuntansi terkunci (`ensure_period_open`).

### C. Guardrail Anti-Typo & Integrasi Audit / Waste
- **FR-10:** Sistem wajib menandai baris sebagai **Anomali** jika saat submit `closing_physical_qty` menghasilkan `|variance_qty| >= 5` dan `|variance_qty| > 0.30 * max(expected_qty, 1)`. Submit final harus ditolak (`HTTP 422`) sampai pengguna mencentang konfirmasi anomali (`is_anomaly_confirmed = true`) dan mengisi catatan singkat pada baris terkait.
- **FR-11:** Setiap aksi `submit`, `reopen`, `lock`, atau koreksi pasca-submit wajib dicatat ke tabel `expense_logs` (`record_expense_log` / `ExpenseLog`) dengan `entity_type = "storefront_opname"`, `actor`, dan ringkasan perubahan (jumlah item, total selisih, total retur).
- **FR-12:** Jika pada saat submit terdapat baris dengan `return_qty > 0`, sistem menyediakan opsi sinkronisasi ringkas (atau flag pencatatan) agar tidak terjadi pencatatan ganda dengan [`InventoryOpname`](../../app/models/inventory_opname.py) (`waste_spoilage`). Secara default pada fase ini, nilai kerugian retur ditampilkan langsung di Dashboard Opname dari `return_qty * hpp/harga`, tanpa otomatis membuat jurnal akuntansi duplikat.

### D. Notifikasi Telegram & Pengingat Harian
- **FR-13:** Tambahkan konfigurasi di [`app/config.py`](../../app/config.py), [`app/api/config.py`](../../app/api/config.py), dan [`app/services/system_setting_service.py`](../../app/services/system_setting_service.py): `opname_chat_id`, `opname_thread_ids`, `opname_reminder_enabled`, `opname_reminder_hour` (0–23, default `21`).
- **FR-14:** Pada submit closing harian sukses, kirim ringkasan terstruktur via `app/bot/telegram_client.py` (format teks bersih tanpa markdown rapuh, menampilkan item berselisih & retur saja agar ringkas dibaca di HP Owner).
- **FR-15:** Scheduler `job_send_daily_opname_reminder` di [`app/scheduler/jobs.py`](../../app/scheduler/jobs.py) berjalan setiap hari pada jam `opname_reminder_hour` (`Asia/Jakarta`) dan mengirim 1 pengingat jika belum ada sesi `submitted`/`locked` untuk hari berjalan.

---

## Non-Goals (Out of Scope)

- **Tidak memasukkan atau memigrasi tab `PettyCash` maupun `Sheet33`:** Pengelolaan kas kecil, talangan, dan kas/bank sudah ditangani oleh modul kas & pengeluaran `CatatanPengeluaran`.
- **Tidak memaksa input opname via chat teks bebas / voice note di Telegram Bot Hermes pada fase ini:** Jalur input harian dari smartphone difokuskan pada **Mobile Web `/opname-etalase`** yang jauh lebih cepat dan deterministik untuk 46–50 SKU angka harian; Telegram digunakan untuk ringkasan hasil submit dan pengingat cutoff.
- **Tidak menggantikan modul akuntansi `InventoryOpname` (nilai rupiah bahan baku) maupun `BaseCakeStockLedger` (stok sponge/base cake dapur):** Modul ini khusus untuk **stok barang jadi siap jual di etalase toko**.
- **Tidak mengubah atau menulis balik data ke file Google Sheets lama secara real-time (two-way sync):** Google Sheets 2026 hanya diimpor satu kali sebagai data historis saat migrasi.
- **Tidak membangun fitur POS kasir baru:** Sistem hanya membaca data `IncomingTransactionItem` yang sudah ada sebagai prefill `Keluar`.

---

## Design Considerations (UX Mobile-First & Anti-Slop)

Mengacu pada [`DESIGN.md`](../../DESIGN.md) (*Editorial Paper & Ink* dengan aksen *Forest Emerald* `#0F6B4E`) dan standar Anti-Slop Mode `during` di [`AGENTS.md`](../../AGENTS.md):

1. **Zero Horizontal Scroll di Smartphone:** Semua kartu opname tersusun vertikal 1 kolom di viewport `360px`–`430px`. Tabel lebar hanya muncul pada tab Analitik Desktop atau diringkas menjadi list kartu di mobile.
2. **Satu Tangan & Numpad Langsung:**
   - Semua input angka memakai `type="number"` + `inputMode="numeric"` + `min={0}`.
   - Tombol stepper `-` dan `+` serta tombol **"Sesuai"** minimal berukuran `44px × 44px` (`min-h-11 min-w-11`).
3. **Pengurangan Beban Ketik:**
   - Toggle default **"Aktif / Ada Stok Saja"** menyembunyikan SKU yang `opening == 0`, `in == 0`, `return == 0`, `out == 0` (mis. `Banoffe` & `Durian Choco`), sehingga staf hanya fokus pada ~30–40 item aktif; item tersembunyi tetap bisa dimunculkan dengan 1 tap.
   - Tombol 1-tap **"Sesuai"** pada tiap kartu langsung menyalin `expected_qty` ke `closing_physical_qty`.
4. **3 UI States Wajib (R-27):**
   - **Loading:** Skeleton kartu terstruktur (bukan spinner kosong di tengah layar).
   - **Empty:** Pesan jelas saat belum ada SKU aktif atau filter pencarian tidak cocok disertai tombol reset filter / tambah varian.
   - **Error:** Pesan penyebab error + tombol **Coba Lagi** tanpa menghilangkan draft `localStorage`.
5. **Indikator Visual Status Baris:**
   - Belum dihitung: border netral `--ledger-hairline`
   - Sudah dihitung & `Selisih == 0`: badge `Pas` (Forest Emerald `#0F6B4E`)
   - `Selisih != 0`: badge nominal selisih (Amber untuk selisih kecil `±1–4`, Rose untuk anomali besar yang butuh konfirmasi)

---

## Technical Considerations

### A. Skema Database Baru (Alembic)
1. **`storefront_skus`**:
   - `id`, `code` (`String(80)`, unique, nullable), `name` (`String(255)`, unique), `category` (`String(100)`, indexed), `unit` (`String(30)`, default `"pcs"`), `menu_product_id` (FK `menu_products.id` `ON DELETE SET NULL`, nullable, indexed), `parent_menu_id` (FK `menu_products.id` `ON DELETE SET NULL`, nullable, indexed), `is_seasonal_variant` (`Boolean`, default `False`), `default_price` (`Numeric(15, 2)`, default `0`), `is_active` (`Boolean`, default `True`, indexed), `sort_order` (`Integer`, default `0`), `notes` (`Text`, nullable), `created_at`, `updated_at`.
2. **`storefront_opname_sessions`**:
   - `id`, `opname_date` (`Date`, unique, indexed), `status` (`String(20)`, default `"draft"`, indexed), `is_historical_backfill` (`Boolean`, default `False`, indexed), `performed_by` (`String(120)`, nullable), `actor` (`String(100)`), `submitted_at` (`DateTime`, nullable), `locked_at` (`DateTime`, nullable), `telegram_sent_at` (`DateTime`, nullable), `notes` (`Text`, nullable), `created_at`, `updated_at`.
3. **`storefront_opname_lines`**:
   - `id`, `session_id` (FK `storefront_opname_sessions.id` `ON DELETE CASCADE`, indexed), `opname_date` (`Date`, indexed), `sku_id` (FK `storefront_skus.id` `ON DELETE RESTRICT`, indexed), `sku_name_snapshot` (`String(255)`), `category_snapshot` (`String(100)`), `unit_snapshot` (`String(30)`), `opening_qty` (`Numeric(12, 2)`), `in_qty` (`Numeric(12, 2)`, default `0`), `in_prefill_qty` (`Numeric(12, 2)`, default `0`), `return_qty` (`Numeric(12, 2)`, default `0`), `return_reason` (`String(120)`, nullable), `out_qty` (`Numeric(12, 2)`, default `0`), `out_prefill_qty` (`Numeric(12, 2)`, default `0`), `expected_qty` (`Numeric(12, 2)`, default `0`), `closing_physical_qty` (`Numeric(12, 2)`, nullable), `variance_qty` (`Numeric(12, 2)`, default `0`), `is_counted` (`Boolean`, default `False`), `is_anomaly_confirmed` (`Boolean`, default `False`), `notes` (`Text`, nullable), `created_at`, `updated_at`, `UniqueConstraint("session_id", "sku_id")`.

### B. Integrasi Backend, Service & Frontend
- **Backend Services:**
  - `app/services/storefront_opname_service.py`: CRUD SKU & tema musiman, generator prefill harian (`ProductionEntry` & `IncomingTransactionItem`), kalkulasi `opening_qty` dari physical closing terakhir, save draft, submit atomic + validasi anomali + audit `ExpenseLog`, rekalkulasi berantai, dan agregasi dashboard/CSV.
  - `app/services/storefront_opname_telegram_service.py` (atau fungsi di `storefront_opname_service.py`): formatter ringkasan closing harian & integrasi `app/bot/telegram_client.py`.
- **Router API (`app/api/storefront_opname.py` didaftarkan di [`app/api/router.py`](../../app/api/router.py)):**
  - `GET /api/v1/opname-etalase/skus`, `POST /api/v1/opname-etalase/skus`, `PUT /api/v1/opname-etalase/skus/{id}`, `POST /api/v1/opname-etalase/skus/sync`
  - `GET /api/v1/opname-etalase/daily?opname_date=YYYY-MM-DD` (mengembalikan sesi + daftar SKU aktif + prefill produksi/POS + opening fisik kemarin)
  - `POST /api/v1/opname-etalase/daily/save-draft`
  - `POST /api/v1/opname-etalase/daily/quick-movement` (tambah `in_qty` atau `return_qty` parsial di siang hari)
  - `POST /api/v1/opname-etalase/daily/submit`
  - `POST /api/v1/opname-etalase/daily/reopen` & `POST /api/v1/opname-etalase/daily/lock`
  - `GET /api/v1/opname-etalase/dashboard` & `GET /api/v1/opname-etalase/dashboard/export`
- **Scheduler & Config:**
  - Tambah `opname_chat_id`, `opname_thread_ids`, `opname_reminder_enabled`, `opname_reminder_hour` ke [`app/config.py`](../../app/config.py), [`app/api/config.py`](../../app/api/config.py), [`app/api/schemas.py`](../../app/api/schemas.py), [`app/services/system_setting_service.py`](../../app/services/system_setting_service.py), dan [`app/scheduler/jobs.py`](../../app/scheduler/jobs.py).
- **Frontend:**
  - `frontend/src/components/opname/StorefrontOpnameTab.tsx` (sub-komponen mobile closing board, quick movement modal, seasonal variant manager, dashboard rekap).
  - Tambah tab/rute `"opname-etalase"` di [`frontend/src/App.tsx`](../../frontend/src/App.tsx), [`frontend/src/components/dashboard-01/dashboard-sidebar.tsx`](../../frontend/src/components/dashboard-01/dashboard-sidebar.tsx), [`frontend/src/components/dashboard-01/dashboard-header.tsx`](../../frontend/src/components/dashboard-01/dashboard-header.tsx), `frontend/src/lib/api.ts`, dan `frontend/src/types/index.ts`.
- **Migrasi Historis:** `scripts/import_opname_excel.py` memakai `openpyxl` dengan parser dinamis berdasarkan header row 3 dan batas tanggal kalender bulan tersebut.

---

## Implementation Steps (Roadmap Eksekusi)

## Step 1: Implementasi Model Database Opname Etalase & Migrasi Alembic
Buat model SQLAlchemy `StorefrontSku`, `StorefrontOpnameSession`, dan `StorefrontOpnameLine` di `app/models/storefront_opname.py`, daftarkan di `app/models/__init__.py`, dan buat migrasi Alembic beserta unit test schema/constraint PostgreSQL/SQLite. Out of scope: business logic prefill POS/produksi dan endpoint HTTP.

## Step 2: Implementasi Katalog SKU Etalase, Hierarki Cake Ready & Sync MenuProduct
Bangun seeder dan service manajemen katalog di `app/services/storefront_opname_service.py` untuk 8 kategori produk (termasuk `Mille Crepes`, `Dubai`, `Fudgy Brownie Pistachio`, dan pemetaan parent-variant `Cake Ready`), lengkap dengan test aktivasi/arsip varian musiman tanpa merusak histori. Out of scope: parser import file Excel 2026.

## Step 3: Implementasi Service Layer Carryover Fisik, Auto-Prefill Hybrid & Guardrail Anomali
Implementasikan logika inti di `app/services/storefront_opname_service.py`: carryover `opening_qty` dari `closing_physical_qty` terakhir, auto-prefill `in_qty` dari `ProductionEntry` (`cake_ready`/`batch_pastry`), auto-prefill hybrid `out_qty` dari `IncomingTransactionItem`, kalkulasi `expected_qty`/`variance_qty`, validasi guardrail typo/anomali, `recalculate_opening_chain`, audit `ExpenseLog`, serta agregasi dashboard/export CSV beserta unit test komprehensif. Out of scope: pengiriman pesan Telegram dan komponen UI frontend.

## Step 4: Implementasi REST API Opname Etalase, RBAC, Config & Proteksi CSRF
Buat `app/api/storefront_opname.py`, schema Pydantic di `app/api/schemas.py`, daftarkan ke `app/api/router.py`, dan terapkan RBAC `require_roles` + CSRF sesuai `app/api/deps.py` (`staff`, `warehouse`, `admin_input`, `admin`), plus penambahan setting `opname_*` di `app/config.py`, `app/api/config.py`, dan `app/services/system_setting_service.py` dengan test API lengkap. Out of scope: UI React dan script import Excel.

## Step 5: Integrasi Notifikasi Closing & Pengingat Cutoff Harian ke Telegram
Tambahkan formatter dan pengirim ringkasan closing harian ke `app/bot/telegram_client.py` saat `submit`, serta job scheduler `job_send_daily_opname_reminder` di `app/scheduler/jobs.py` dengan konfigurasi runtime `opname_reminder_hour` dan unit test mock Telegram/scheduler. Out of scope: command input natural-language/voice opname di bot Telegram Hermes.

## Step 6: Implementasi Skrip Import Historis Google Sheets 2026 (Jan–Des)
Buat `scripts/import_opname_excel.py` untuk mengimpor sheet `Jan`–`Des` (membedakan header Day 1 `Jan`/`Feb–Okt`/`Nov–Des`, memangkas hari overflow template 31 hari, memetakan induk `Cake Ready` & alias SKU, mengabaikan `PettyCash` & `Sheet33`, dan menandai `is_historical_backfill = true` + idempoten `--dry-run`) beserta unit test parsing/import. Out of scope: impor tab `PettyCash` atau sinkronisasi dua arah ke Google Sheets.

## Step 7: Implementasi Halaman Mobile-First `/opname-etalase` & Dashboard Rekap
Bangun tipe TypeScript (`frontend/src/types/index.ts`), client API (`frontend/src/lib/api.ts`), komponen mobile-first `StorefrontOpnameTab` (filter chip kategori, toggle aktif, stepper 44px `inputmode="numeric"`, 1-tap `Sesuai`, modal konfirmasi anomali, offline draft `localStorage`, manajemen varian bulanan, dashboard rekap tahunan & CSV export), serta integrasi rute `/opname-etalase` di `App.tsx`, `dashboard-sidebar.tsx`, dan `dashboard-header.tsx` sesuai `DESIGN.md` dan Anti-Slop Mode `during`. Out of scope: perubahan halaman Kas/Expense atau POS.

## Step 8: Verifikasi End-to-End, Review Keamanan/Kualitas & Pembaruan Dokumentasi
Jalankan `pytest` penuh, typecheck/build frontend (`npm run build` / `tsc`), verifikasi UI di browser desktop & mobile viewport (`375x812`) untuk seluruh state Loading/Empty/Error, serta perbarui dokumentasi modul bila diperlukan.

---

## Success Metrics

- **Waktu Pengisian Closing Harian di HP:** Staf dapat menyelesaikan hitung dan submit opname harian seluruh SKU aktif dalam **< 2 menit** (turun drastis dari input matriks 200+ kolom di Google Sheets).
- **Zero Formula Drift & Zero Carryover Error:** 100% `opening_qty` hari berikutnya berasal dari `closing_physical_qty` hari sebelumnya; 0 kejadian selisih hari ke-N terakumulasi palsu ke hari ke-N+1..31, dan 0 error `#N/A` saat varian tema `Cake Ready` berganti bulan.
- **Akurasi Data & Reduksi Typo Ekstrem:** Seluruh anomali selisih (`|variance| >= 5` & `> 30%`) tertahan oleh dialog konfirmasi sebelum tersimpan; seluruh item baru/musiman tetap tertaut ke induk jenisnya.
- **Kepatuhan Operasional:** >= 95% hari operasional memiliki sesi berstatus `submitted`/`locked` tepat waktu sebelum tengah malam berkat prefill otomatis dan pengingat Telegram.

---

## Open Questions

1. **Jam cutover operasional & saldo awal fisik hari pertama:** Pada tanggal berapa tim outlet mulai berhenti mengisi Google Sheets dan melakukan 1x submit opname fisik perdana di `/opname-etalase` sebagai basis `opening_qty` hari berikutnya?
2. **Jam pengiriman pengingat Telegram (`opname_reminder_hour`):** Apakah default pengingat pukul `21:00` WIB sudah sesuai dengan jam tutup toko, atau perlu disesuaikan ke `20:30` / `21:30` WIB?
3. **Pemetaan alias nama produk POS (`IncomingTransactionItem`) ke SKU etalase:** Setelah fase database berjalan, perlu dicek sekilas apakah ada nama item di struk POS (mis. paket bundling atau promo) yang tidak boleh otomatis memotong `out_qty` 1:1 tanpa rasio/mapping khusus.
