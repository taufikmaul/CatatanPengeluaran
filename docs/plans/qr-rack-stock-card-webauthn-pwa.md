# Implementation Plan: QR Stock Card Rak, Manajemen Rak, Staff WebAuthn Fingerprint, RBAC & PWA App

Dokumen rencana implementasi terstruktur untuk menggabungkan **Manajemen Rak + QR Stock Card**, **Staff Management + WebAuthn Fingerprint Login** (hardening mengikuti prinsip `better-auth-security-best-practices` pada FastAPI), **Matriks Akses Role PWA** (termasuk role baru `accountant`), dan **PWA Installable App** pada `/app/`.

---

## Matriks Akses Role PWA (Hasil Perbaikan Blind Spot)

| Role | Label UI | Akses Menu & Fitur Utama PWA | Batasan Keamanan |
| :--- | :--- | :--- | :--- |
| `staff` | **Staff Biasa** | QR Rak / Display (status stok interaktif, `ambil`, `kembalikan`, `restock`, `waste`, `opname`, `pindah`), Scan QR Aset, Belanja (Request Belanja + Penerimaan Barang), Produksi (Catatan Produksi, Waste, Stock Prepared), Opname Etalase | Tidak melihat nilai Rupiah/HPP/margin, tidak bisa kelola user/config/approval/akuntansi |
| `warehouse` | **Gudang** | Seluruh akses `staff` + Manajemen Rak (atur isi rak, cetak stiker QR), Penerimaan Gudang, Monitoring Barang Belum Ditempatkan & Alert Stok | Tidak melihat laporan akuntansi, approval belanja, atau staff management |
| `purchasing` | **Purchasing** | Request Belanja, List Belanja & PO, Purchasing, Vendor/Supplier, Master Item, Stok Bahan & Alert Reorder | Tidak bisa approval belanja final, kelola akuntansi/jurnal, atau kelola akun staf |
| `admin_input` | **Admin Akuntan** | Input & kelola Transaksi (Pengeluaran, Pemasukan, Hutang/Piutang, Talangan, Pemindahan Dana) | Tidak mengakses Laporan Akuntansi (Laba Rugi/Neraca), Tutup Buku, Approval, Staff Management, atau Config |
| `accountant` | **Akuntan** *(Baru)* | Seluruh akses Transaksi + Laporan Akuntansi & Laporan Umum (Jurnal, Laba Rugi, Neraca, Arus Kas, Prepaid, Penyesuaian Jurnal, Period Lock) | Tidak mengakses Approval Belanja, Staff Management, atau Config Sistem |
| `admin` | **Owner** | Akses penuh: Statistik, Approval Belanja, List Belanja, Purchasing, Akuntansi, Manajemen Rak, Produksi & Opname, Master Data/Menu/Resep, Staff Management (tambah/nonaktifkan akun, reset PIN, cabut passkey HP hilang), dan Config Sistem | — |

---

## Step 1 — Skema Database & Migrasi Alembic (Rak, Akun Staf & WebAuthn)

**Intent**: Menambahkan model SQLAlchemy dan migrasi Alembic untuk manajemen akun staf individual, kredensial passkey WebAuthn, tantangan auth sekali pakai, master rak, isi rak, dan buku kartu stok per rak.
**Tags**: `impl, db, security`
**Scope**:
- `app/models/staff_auth.py` (atau perluasan model auth): `staff_accounts` (`id`, `staff_code`, `name`, `role`, `pin_hash`, `pin_salt`, `is_active`, `auth_source`, `external_ref`), `webauthn_credentials` (`credential_id`, `staff_account_id`, `public_key`, `sign_count`, `transports`, `device_name`, `created_at`, `last_used_at`, `revoked_at`), dan `webauthn_challenges` (`challenge`, `staff_account_id`, `ceremony`, `expires_at`, `used_at`).
- `app/models/storage_rack.py`: `storage_racks` (`code`, `name`, `zone`, `description`, `qr_token`, `is_active`), `storage_rack_items` (`rack_id`, `master_item_id`, `current_qty_base`, `min_qty`, `max_qty`, `tracking_mode`, `sort_order`), dan `rack_stock_movements` (`rack_id`, `master_item_id`, `action`, `qty_input`, `unit_input`, `qty_base_delta`, `balance_after_base`, `pair_movement_id`, `linked_inventory_movement_id`, `staff_account_id`, `actor`, `actor_name`, `auth_source`, `notes`, `created_at`).
- File migrasi Alembic `alembic revision --autogenerate` yang bersih untuk PostgreSQL dan SQLite test.
**Acceptance**:
- `alembic upgrade head` berjalan bersih tanpa error constraint atau foreign key.
- Semua model terimport di `app/models/__init__.py` dengan type hints lengkap dan indeks pada `qr_token`, `credential_id`, dan `(rack_id, master_item_id)`.
- Kolom `rack_stock_movements` sudah mencakup field siap pakai untuk integrasi `Yuk Damel` (`staff_account_id`, `auth_source`, `actor_name`).
**Out of scope**: Endpoint API, logika bisnis layanan, perubahan tabel `inventory_movements`, dan komponen frontend.

---

## Step 2 — WebAuthn Fingerprint Auth, Staff Management API & Security Hardening

**Intent**: Mengimplementasikan login staf individual berbasis PIN fallback dan WebAuthn/Passkey sidik jari pada FastAPI beserta manajemen staf oleh Owner dan penguatan keamanan sesuai standar `better-auth-security-best-practices`.
**Tags**: `impl, security`
**Scope**:
- Tambah dependensi `webauthn` di `requirements.txt`.
- Buat `app/services/staff_auth_service.py` dan `app/api/staff.py` + perbarui `app/api/auth.py` & `app/services/dashboard_auth_service.py`:
  - CRUD `staff_accounts` khusus `admin` (buat akun, ubah role/status, reset PIN, cabut passkey/credential perangkat hilang).
  - Endpoint WebAuthn register-options, register-verify, login-options, login-verify, dan staff-pin-login.
  - Sesi token menyimpan `staff_id`, `staff_name`, `role`, dan `auth_method` dengan backward compatibility untuk OTP/role login lama.
- Penguatan keamanan:
  - Validasi ketat `origin` dan `rp_id` WebAuthn, challenge random 32-byte single-use TTL singkat, increment & verifikasi `sign_count`.
  - Rate limiter (`SlidingWindowRateLimiter`), progressive delay, IP lockout, audit trail `DashboardAccessLog`, dan pesan error generik anti-enumerasi.
  - Ubah default `cookie_samesite` di `app/config.py` ke `"lax"` agar scan QR dari kamera eksternal tetap membawa sesi (dengan proteksi CSRF `catpen_csrf` + validasi Origin pada mutasi), dan perbarui `Permissions-Policy` di `app/main.py` menjadi `camera=(self)`.
**Acceptance**:
- Alur registrasi passkey dan login WebAuthn + fallback PIN staf terverifikasi melalui unit test dengan signature/challenge validation dan rate limit aktif.
- Token sesi tetap memakai cookie `HttpOnly`, `Secure` (HTTPS), `SameSite=Lax`, dan CSRF header `X-CSRF-Token` pada mutasi.
- Owner dapat mencabut passkey perangkat tertentu sehingga login dengan credential tersebut langsung ditolak `401`.
**Out of scope**: Logika CRUD/transaksi rak dan komponen UI React.

---

## Step 3 — Penyelarasan Matriks RBAC & Role Baru `accountant` (Akuntan)

**Intent**: Menambahkan role `accountant` (`Akuntan`) serta menyelaraskan izin seluruh role (`staff`, `warehouse`, `purchasing`, `admin_input`, `accountant`, `admin`) antara backend FastAPI dan payload `AuthPermissions`.
**Tags**: `impl, security`
**Scope**:
- Perbarui `ROLE_LABELS`, `get_role_permissions`, `AuthPermissions` di `app/api/auth.py` dan `app/api/schemas.py` untuk mendukung `accountant` serta memetakan izin granular (`can_view_accounting`, `can_receive_warehouse`, `can_manage_racks`, `can_manage_staff`, `can_view_stock_card`, `can_view_storefront_opname`, `can_view_suppliers`).
- Audit dan perbarui `require_roles(...)` pada router terkait: `app/api/accounting_entries.py`, `app/api/reports.py`, `app/api/expenses.py`, `app/api/incoming_transactions.py`, `app/api/journal_adjustments.py`, `app/api/prepaid_expenses.py`, `app/api/accounting_locks.py`, `app/api/purchase_requests.py` (termasuk izin Penerimaan Barang untuk `staff` & `warehouse`), `app/api/suppliers.py`, `app/api/master_items.py`, `app/api/storefront_opname.py`, `app/api/production.py`, dan `app/api/inventory.py` agar matriks 6 role di atas terpenuhi tanpa membocorkan data finansial ke `staff`/`warehouse`.
**Acceptance**:
- `GET /api/v1/auth/status` mengembalikan role `accountant` beserta `permissions` terstruktur untuk seluruh 6 role.
- Role `staff` dapat mengakses QR Rak, Request & Penerimaan Barang, Produksi, Opname Etalase, dan QR Aset namun ditolak (`403`) saat mengakses endpoint keuangan/laporan akuntansi/approval belanja.
- Role `accountant` dapat membaca & mengelola transaksi serta laporan/jurnal akuntansi namun ditolak (`403`) pada endpoint khusus Owner (`staff management`, `approval belanja`, `config`).
**Out of scope**: Perubahan tampilan UI frontend dan logika bisnis transaksi rak.

---

## Step 4 — Backend Manajemen Rak & Stock Card QR Transaksional

**Intent**: Membangun service dan REST API manajemen rak, pelacakan barang belum ditempatkan, serta endpoint scan QR dan 6 aksi stock card transaksional dengan locking konkurensi dan proteksi anti-double-cut BOM.
**Tags**: `impl, db`
**Scope**:
- Buat `app/services/rack_service.py` dan `app/api/racks.py`, lalu daftarkan di `app/api/router.py`.
- CRUD rak (`gudang` / `dapur` / `lainnya`) + assignment daftar `MasterItem` dalam 1 rak + perhitungan saldo `Belum Ditempatkan` (`saldo_global - sum(saldo_rak)`).
- Endpoint scan `GET /api/v1/racks/label/{qr_token}` (wajib login, menyembunyikan nilai Rupiah untuk role non-finansial) dan endpoint mutasi `POST /api/v1/racks/{rack_id}/transactions`.
- Implementasi 6 aksi (`ambil`, `kembalikan`, `restock`, `waste`, `opname`, `pindah`) menggunakan `convert_qty_to_master_base()`, row-level lock `SELECT ... FOR UPDATE` pada `storage_rack_items`, Opsi B Hybrid (`bom_log` vs `sync_global` untuk `ambil`/`kembalikan`, `restock` dari stok belum ditempatkan tanpa dobel `receipt`, transfer atomik `pindah` lintas rak, `waste` sinkron ke `InventoryMovement`, serta `opname` per rak yang aman untuk item multi-rak).
**Acceptance**:
- Semua 6 aksi transaksional menulis `rack_stock_movements` lengkap dengan audit aktor (`staff_account_id`, `actor_name`, `auth_source`) dan menjaga konsistensi saldo rak terhadap `InventoryMovement`.
- Aksi `restock` dan `pindah` tidak menciptakan `receipt` atau konsumsi ganda di `InventoryMovement`.
- Permintaan scan atau mutasi tanpa login ditolak `401`, dan `opname` pada item multi-rak tidak menimpa saldo rak lain.
**Out of scope**: Komponen UI frontend, cetak label QR, dan konfigurasi PWA.

---

## Step 5 — Frontend Staff Management, WebAuthn Login & Role-Based PWA Shell

**Intent**: Membangun halaman pengelolaan akun staf untuk Owner, modal login sidik jari WebAuthn + PIN staf, dan shell navigasi PWA berbasis role (`Staff`, `Owner`, `Purchasing`, `Admin Akuntan`, `Akuntan`).
**Tags**: `impl, security`
**Scope**:
- Tambah API client & types di `frontend/src/lib/api.ts` dan `frontend/src/types/index.ts` untuk `staff_accounts`, WebAuthn ceremonies, dan role `accountant`.
- Buat komponen `StaffManagementPanel` (khusus Owner di Config/Pengaturan) untuk tambah staf, pilih role (termasuk `accountant` & `warehouse`), reset PIN, dan cabut passkey aktif bila HP hilang/ganti perangkat.
- Perbarui flow login di `frontend/src/App.tsx` (login staf dengan pilihan cepat / kode staf + PIN, aktivasi passkey `navigator.credentials.create`, dan 1-tap login biometrik `navigator.credentials.get`).
- Terapkan routing & menu adaptif mobile/PWA sesuai matriks 6 role (`Staff`, `Gudang`, `Purchasing`, `Admin Akuntan`, `Akuntan`, `Owner`) termasuk akses `Staff` ke Opname Etalase & QR Aset, akses `Purchasing` ke Alert Reorder/Master Item, serta akses `Owner` ke Staff Management & Manajemen Rak.
**Acceptance**:
- TypeScript check (`tsc`) lolos tanpa error dan UI login menampilkan tombol sidik jari saat browser mendukung `PublicKeyCredential` dengan fallback PIN yang tetap berfungsi.
- Setiap role hanya melihat tab navigasi dan fitur PWA sesuai matriks aksesnya, dengan state loading, error, dan empty state lengkap.
**Out of scope**: UI Manajemen Rak, halaman scan QR rak, dan konfigurasi service worker PWA.

---

## Step 6 — Frontend Manajemen Rak, Cetak Stiker QR Rak & Halaman Scan Transaksional

**Intent**: Membuat UI pengaturan rak dan stok belum ditempatkan, modal cetak stiker QR rak (1 QR + nama rak + daftar item), scanner kamera in-app, serta halaman scan mobile-first untuk 6 aksi stock card.
**Tags**: `impl`
**Scope**:
- Tambah sub-tab `Rak & QR` di `frontend/src/components/inventory/MaterialInventoryTab.tsx` (daftar rak per zona, banner barang belum ditempatkan, editor isi rak multi-item, riwayat per rak).
- Buat `RackLabelPrintModal.tsx` (A4 2 kolom & Thermal 58mm, mengikuti pola `AssetLabelPrintModal.tsx`) berisi 1 QR per rak, nama/kode rak, dan daftar nama item di bawah QR tanpa posisi slot.
- Buat halaman `/stok-bahan/rak/:qrToken` (`RackQrScanPage.tsx`) + modal scanner kamera (`QrCameraScannerModal.tsx` memakai `BarcodeDetector` dengan fallback manual/input URL) untuk melihat status stok rak secara interaktif, memilih satuan (`MasterItemPackaging`), dan menjalankan `Ambil`, `Kembalikan`, `Restock`, `Waste`, `Opname`, dan `Pindah`.
**Acceptance**:
- Staf dapat men-scan atau membuka URL QR rak, melihat daftar barang rak dan sisa stok, lalu mengeksekusi 6 aksi dengan pilihan satuan beli/ecer/resep dan melihat kartu riwayat terbarui seketika.
- Stiker QR tercetak rapi dalam mode A4 dan Thermal 58mm hanya menampilkan QR, nama/kode rak, dan daftar nama barang di bawahnya.
- Seluruh nilai Rupiah tersembunyi untuk role non-finansial (`staff`, `warehouse`).
**Out of scope**: Registrasi service worker PWA dan pengujian backend Python.

---

## Step 7 — PWA Manifest, Service Worker & Penyajian Aset Statis FastAPI

**Intent**: Menjadikan aplikasi `/app/` installable sebagai PWA lintas HP staf & Owner dengan service worker yang aman untuk data stok real-time dan disajikan dengan header yang benar oleh FastAPI.
**Tags**: `impl`
**Scope**:
- Tambah `frontend/public/manifest.webmanifest` (`scope: "/app/"`, `start_url: "/app/"`, `display: "standalone"`), ikon aplikasi PNG/SVG (`192x192`, `512x512`, `apple-touch-icon`), dan meta tag Apple/PWA di `frontend/index.html`.
- Tambah `frontend/public/sw.js` dan registrasi di `frontend/src/main.tsx` dengan strategi cache-first khusus `/app/assets/*` (hashed Vite bundles) dan network-only/network-first untuk `/api/*` dan navigasi HTML, plus indikator offline di UI yang mencegah mutasi stok saat offline.
- Perbarui `app/main.py` untuk menyajikan `/app/manifest.webmanifest`, `/app/sw.js` (`Cache-Control: no-cache`), dan folder ikon sebelum catch-all SPA `/app/{full_path:path}`.
**Acceptance**:
- `npm run build` menghasilkan `manifest.webmanifest`, `sw.js`, dan ikon di `frontend/dist/`.
- Endpoint `/app/manifest.webmanifest` dan `/app/sw.js` mengembalikan MIME type valid (`application/manifest+json` dan `application/javascript`) bukan `index.html`.
- Aplikasi memblokir tombol submit transaksi rak saat `navigator.onLine === false` dengan pesan jelas.
**Out of scope**: Fitur bisnis rak baru atau perubahan skema database.

---

## Step 8 — Pengujian Regresi, Keamanan & Verifikasi Build End-to-End

**Intent**: Memastikan keandalan seluruh alur autentikasi sidik jari, RBAC role `accountant`, transaksi stock card rak konkuren, dan build frontend PWA sebelum siap dipakai produksi.
**Tags**: `test, security`
**Scope**:
- Tambah `tests/test_webauthn_staff_auth.py` (registrasi/verifikasi WebAuthn mock ceremony, challenge replay rejection, rate limit/lockout, revoke passkey, dan isolasi RBAC 6 role termasuk `accountant`).
- Tambah `tests/test_racks_stock_card.py` (manajemen rak, perhitungan belum ditempatkan, 6 aksi stock card, konversi kemasan, anti-double-cut BOM, multi-rack opname safety, dan locking).
- Jalankan suite `pytest` dan `cd frontend && npm run build` serta verifikasi `alembic check` / migrasi.
**Acceptance**:
- Seluruh test baru dan suite `pytest` existing lolos tanpa kegagalan atau assertion yang dilemahkan.
- `cd frontend && npm run build` (`tsc && vite build`) selesai dengan exit code 0.
- Tidak ada regresi pada ledger produksi BOM, penerimaan PO, maupun endpoint asset QR existing.
**Out of scope**: Setup domain HTTPS/reverse proxy di server produksi dan integrasi eksternal aplikasi `Yuk Damel`.
