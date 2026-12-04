# Rencana Pengembangan Jenis Transaksi Akuntansi Lanjutan (SAK EMKM)

Dokumen rencana implementasi untuk memperluas jenis transaksi akuntansi pada `CatatanPengeluaran` di luar belanja operasional, talangan, penjualan POS/aggregator, dan transfer antar rekening — mencakup **Modal & Prive**, **Pinjaman & Cicilan**, **Piutang/DP Pelanggan & Refund**, **Kasbon Karyawan**, **Pendapatan/Beban Non-Operasional, Pajak, Deposit & Selisih Kasir**, **Beban Dibayar Dimuka (Prepaid) & Amortisasi**, **Stock Opname/Waste**, **Jurnal Penyesuaian**, serta **Kunci Tutup Buku Periode (`Period Lock`)** dengan sinkronisasi penuh ke Saldo Rekening, Cashflow Harian, Laporan SAK EMKM, dan Audit Log.

---

## Step 1 — Skema Database & Migrasi Alembic Transaksi Akuntansi Lanjutan

**Intent**: Menambahkan model SQLAlchemy untuk seluruh entitas transaksi baru di `app/models/`: `AccountingEntry` (`app/models/accounting_entry.py` untuk `modal_setor`, `prive`, `pendapatan_lain`, `beban_lain`, `cash_over_short`, `security_deposit`, `deposit_refund`, `tax_accrual`, `tax_payment`, `purchase_return`), `LoanFacility` & `LoanInstallment` (`app/models/loan.py`), `EmployeeLoan` & `EmployeeLoanPayment` (`app/models/employee_loan.py`), `IncomingPayment` (`app/models/incoming_payment.py`) beserta kolom piutang/DP pada `IncomingTransaction` (`paid_amount`, `due_date`, `customer_phone`, `delivery_date`), `PrepaidExpense` & `PrepaidAmortization` (`app/models/prepaid_expense.py`), `InventoryOpname` (`app/models/inventory_opname.py`), `JournalAdjustment` & `JournalAdjustmentLine` (`app/models/journal_adjustment.py`), serta `AccountingPeriodLock` (`app/models/accounting_period_lock.py`). Daftarkan model di `app/models/__init__.py`, definisikan skema Pydantic di `app/api/schemas.py`, dan buat migrasi Alembic.

- **Acceptance**:
  1. Seluruh model baru dan relasi foreign key (`bank_accounts`, `expenses`, `incoming_transactions`) memiliki type hints eksplisit, indeks tanggal/status, dan terdaftar di `app/models/__init__.py`.
  2. Migrasi Alembic berjalan bersih untuk `alembic upgrade head` maupun `alembic downgrade -1` pada database kosong tanpa merusak tabel existing.
  3. Skema Pydantic di `app/api/schemas.py` mencakup validasi input/output deterministik untuk semua entitas transaksi baru.
- **Out of scope**: Pembuatan service bisnis, endpoint API, atau perubahan UI frontend.

---

## Step 2 — Guard Kunci Periode Akuntansi (`Period Lock`) & Kontrak Audit Log Terpadu

**Intent**: Mengimplementasikan `app/services/accounting_lock_service.py` dan endpoint `/api/v1/accounting/period-locks` di router baru atau terintegrasi (`app/api/router.py`) dengan otorisasi ketat role `admin` untuk mengunci/membuka periode bulanan, serta menyediakan helper `ensure_period_open` yang menolak mutasi transaksi pada periode terkunci (HTTP 409). Perluas juga query filter dan ekspor CSV pada `app/api/expenses.py` (`/logs` dan `/logs/export`) serta `ExpenseLog` (`app/models/expense_log.py`) agar mendukung `entity_type` dan `action` seluruh modul transaksi akuntansi baru.

- **Acceptance**:
  1. Hanya role `admin` yang dapat mengunci atau membuka kunci periode; role lain menerima HTTP 403.
  2. Pemanggilan `ensure_period_open` menolak transaksi di bulan yang terkunci dengan HTTP 409 Conflict dan menyertakan detail periode terkunci.
  3. `GET /api/v1/expenses/logs` dan `GET /api/v1/expenses/logs/export` mendukung filter `entity_type` untuk seluruh tipe entitas akuntansi baru tanpa mematahkan filter `EXPENSE`, `TRANSFER`, dan `REIMBURSEMENT`.
- **Out of scope**: Pembuatan tabel dan endpoint CRUD transaksi non-operasional, pinjaman, atau prepaid.

---

## Step 3 — Service & API Transaksi Ekuitas, Non-Operasional, Pajak, Deposit & Selisih Kasir

**Intent**: Mengimplementasikan `app/services/accounting_entry_service.py` dan router `app/api/accounting_entries.py` (`/api/v1/accounting-entries`, didaftarkan di `app/api/router.py`) untuk CRUD transaksi `modal_setor`, `prive`, `pendapatan_lain`, `beban_lain`, `cash_over_short`, `security_deposit`, `deposit_refund`, `tax_accrual`, `tax_payment`, dan `purchase_return`. Setiap mutasi memvalidasi izin role (`admin` untuk modal/prive/pajak/delete), memeriksa `ensure_period_open`, memvalidasi URL bukti transfer via `validate_safe_proof_url`, dan merekam audit trail ke `ExpenseLog` lewat `record_expense_log`.

- **Acceptance**:
  1. Endpoint CRUD `/api/v1/accounting-entries` mendukung filter tanggal, `entry_type`, dan `bank_account_id`, serta memblokir akses tulis sensitif dari role non-admin dan menolak tanggal pada periode terkunci.
  2. Setiap create, update, dan delete `AccountingEntry` menyimpan `bank_account_id`, waktu transaksi, `performed_by`, `proof_url`, `reference_no`, dan snapshot perubahan di `ExpenseLog` (`entity_type="accounting_entry"`).
  3. Unit test `pytest` memverifikasi validasi nominal > 0, validasi `proof_url`, RBAC role guard, dan logging lengkap.
- **Out of scope**: Kalkulasi laporan SAK EMKM, cashflow harian, dan UI frontend.

---

## Step 4 — Service & API Pinjaman Usaha (`LoanFacility`) dan Kasbon Karyawan (`EmployeeLoan`)

**Intent**: Mengimplementasikan `app/services/loan_service.py` + `app/api/loans.py` (`/api/v1/loans`) untuk pencairan pinjaman modal/leasing dan pembayaran cicilan yang memecah pokok pinjaman, beban bunga, serta biaya admin beserta bukti transfer; serta `app/services/employee_loan_service.py` + `app/api/employee_loans.py` (`/api/v1/employee-loans`) untuk pencairan kasbon karyawan dan pelunasan via setoran balik ataupun potongan otomatis pada `Expense` kategori `Gaji`, keduanya terikat pada `ensure_period_open` dan `ExpenseLog`.

- **Acceptance**:
  1. Pencatatan cicilan `LoanFacility` secara atomik memperbarui sisa pokok terutang, memvalidasi pokok cicilan tidak melebihi sisa pinjaman, serta menyimpan bukti bayar dan log `ExpenseLog` (`entity_type="loan"`).
  2. Pelunasan `EmployeeLoan` mendukung pembayaran kas/transfer ke rekening maupun metode `payroll_deduction` tertaut `expense_id`, dan mencegah pelunasan melebihi sisa kasbon (`status` otomatis menjadi `paid` saat lunas).
  3. Kedua router terdaftar di `app/api/router.py` dan lulus unit test CRUD, edge case overpayment, serta audit log.
- **Out of scope**: Sinkronisasi agregasi ke `accounting_service.py`, `cashflow_service.py`, dan komponen React.

---

## Step 5 — Perluasan Piutang Usaha, DP Pre-Order & Refund (`IncomingPayment`)

**Intent**: Mengimplementasikan `app/services/incoming_payment_service.py` dan memperluas `app/api/incoming_transactions.py` untuk mendukung transaksi penjualan berstatus `dp` dan `receivable` (pre-order custom cake, catering, dan invoice B2B), pencatatan termin pembayaran (`dp`, `installment`, `settlement`) maupun `refund` parsial di tabel `IncomingPayment` lengkap dengan rekening bank penerima, bukti transfer, `reference_no`, `received_by`, daftar aging piutang, guard `ensure_period_open`, serta log audit ke `ExpenseLog`.

- **Acceptance**:
  1. Transaksi masuk bertipe `dp` atau `receivable` menghitung `paid_amount` kumulatif (dikurangi `refund`) dan otomatis mengubah `IncomingTransaction.status` menjadi `paid` ketika sisa tagihan <= 0.
  2. Endpoint aging piutang dan riwayat pembayaran `IncomingPayment` mengembalikan sisa tagihan per jatuh tempo beserta audit trail `ExpenseLog` (`entity_type="incoming"`).
  3. Unit test `pytest` memverifikasi alur DP -> pelunasan -> refund parsial lintas tanggal serta penolakan edit pada periode terkunci.
- **Out of scope**: Kalkulasi laporan Neraca/Laba Rugi/Cashflow pusat dan perubahan UI import CSV POS.

---

## Step 6 — Beban Dibayar Dimuka (`Prepaid`), Stock Opname/Waste & Jurnal Penyesuaian

**Intent**: Mengimplementasikan `app/services/prepaid_service.py` + `app/api/prepaid_expenses.py` (`/api/v1/prepaid-expenses` untuk sewa tahunan/asuransi beserta generate `PrepaidAmortization` bulanan yang idempoten per periode), `app/services/inventory_opname_service.py` + `app/api/inventory_adjustments.py` (`/api/v1/inventory-adjustments` untuk input nilai persediaan awal/akhir dan pembuangan bahan kedaluwarsa/waste), serta `app/services/journal_adjustment_service.py` + `app/api/journal_adjustments.py` (`/api/v1/journal-adjustments` untuk jurnal koreksi seimbang `total_debit == total_credit`), lengkap dengan `ensure_period_open` dan `ExpenseLog`.

- **Acceptance**:
  1. Generate amortisasi prepaid membagi nilai biaya secara proporsional per bulan sepanjang rentang kontrak dan bersifat idempoten jika dijalankan ulang pada bulan yang sama.
  2. `JournalAdjustment` menolak penyimpanan jika jumlah baris < 2 atau `abs(sum(debit) - sum(credit)) > 0.01`, dan mencatat detail baris pada `ExpenseLog`.
  3. `InventoryOpname` mencatat nilai stok fisik serta waste per periode beserta audit log dan lulus seluruh unit test `pytest`.
- **Out of scope**: Pembuatan kartu mutasi stok per SKU real-time dari resep POS dan integrasi laporan keuangan pusat.

---

## Step 7 — Sinkronisasi Cashflow Harian, Saldo Rekening & Laporan SAK EMKM

**Intent**: Memperbarui `app/services/bank_account_service.py`, `app/services/cashflow_service.py`, dan `app/services/accounting_service.py` (`get_accounting_report`, `_compute_retained_earnings_before`) agar seluruh transaksi baru tersinkronisasi deterministik ke estimasi saldo rekening, arus kas harian/CSV, dan laporan SAK EMKM: tambahkan **Arus Kas Aktivitas Pendanaan**, perluas akun **Neraca** (`Piutang Usaha 1-1210`, `Piutang Karyawan 1-1250`, `Persediaan 1-1300`, `Beban Dibayar Dimuka 1-1400`, `Uang Jaminan 1-2300`, `Uang Muka Pelanggan 2-1300`, `Hutang Pajak 2-1400`, `Pinjaman Bank 2-2100`, `Modal Disetor 3-1200`, `Prive 3-3000`), koreksi HPP Aktual dengan `InventoryOpname` + `purchase_return`, dan masukkan pos non-operasional, bunga pinjaman, amortisasi prepaid, waste, serta `JournalAdjustment` ke Laba Rugi dan Laba Ditahan.

- **Acceptance**:
  1. Saldo rekening di `bank_account_service.py` dan `daily_cashflow` di `cashflow_service.py` mencerminkan arus kas aktual dari `AccountingEntry`, `LoanFacility`, `EmployeeLoan` (kas), `PrepaidExpense`, dan termin `IncomingPayment` per tanggal transaksi/bayar.
  2. Laporan `get_accounting_report` menyertakan `arus_kas.aktivitas_pendanaan` dan menjaga persamaan Neraca seimbang (`total_aset == subtotal_kewajiban + subtotal_ekuitas`) pada periode multi-bulan yang menggabungkan modal, prive, pinjaman, cicilan bunga/pokok, kasbon, DP pelanggan, dan amortisasi sewa.
  3. Test regresi existing (`test_accounting_report.py`, `test_cashflow_export.py`, `test_talangan_transfer_and_bank_transfer_sync.py`) tetap lulus 100%.
- **Out of scope**: Perubahan tampilan komponen UI frontend.

---

## Step 8 — Antarmuka Frontend Kas, Transaksi Lanjutan, Akuntansi & Audit Log

**Intent**: Menambahkan tipe TypeScript dan helper API client pada `frontend/src/types/index.ts` dan `frontend/src/lib/api.ts`, serta membangun dan mengintegrasikan UI pada `CashflowHubView.tsx` (panel transaksi Modal/Prive & Non-Op, Pinjaman & Cicilan, Kasbon Karyawan, dan dukungan DP/Piutang di `IncomingTransactionsTab.tsx` / `IncomingTransactionFormModal.tsx`), `AccountingTab.tsx` & `GovernanceHubView.tsx` (Arus Kas Pendanaan, akun Neraca baru, Prepaid & Amortisasi, Stock Opname/Waste, Jurnal Penyesuaian, serta kontrol Period Lock), dan memperluas `ExpenseActivityLogModal.tsx` agar menampilkan seluruh `entity_type` baru, dengan upload bukti transfer (maks 10 MB), state Loading/Error/Empty, responsivitas mobile, dan kontras WCAG AA.

- **Acceptance**:
  1. Pengguna dapat membuat, mengedit, mengunggah bukti transfer (maks 10 MB via `/api/v1/transfer-proofs`), dan menghapus transaksi akuntansi baru serta melihat pembaruan saldo rekening, cashflow, laporan SAK EMKM, dan log aktivitas secara otomatis melalui invalidasi cache TanStack Query.
  2. Periode yang terkunci menampilkan indikator `Terkunci` pada UI akuntansi/form dan menonaktifkan aksi mutasi terlarang bagi non-admin atau menampilkan pesan error yang jelas.
  3. Seluruh state UI (Loading, Error, Empty), aksesibilitas keyboard, kontras warna WCAG AA, serta `npx tsc --noEmit` dan `npm run build` di `frontend/` bersih tanpa error.
- **Out of scope**: Pembuatan halaman baru di luar hub Cashflow dan Akuntansi/Governance maupun integrasi bot Telegram Hermes.

---

## Step 9 — Pengujian End-to-End, Regresi Backend & Build Production Frontend

**Intent**: Menambahkan integration/E2E test suite di `tests/test_accounting_transactions_expansion.py` untuk menguji skenario siklus akuntansi lengkap lintas bulan (setor modal, prive, pinjaman + cicilan pokok/bunga, kasbon + potong gaji, DP/piutang pelanggan + refund, sewa prepaid + amortisasi, stock opname/waste, selisih kasir, jurnal penyesuaian, period lock, dan audit log CSV export), lalu menjalankan `pytest` penuh beserta build verification produksi `frontend/`.

- **Acceptance**:
  1. Suite test E2E baru memverifikasi persamaan Neraca seimbang, konsistensi cashflow harian vs saldo rekening, serta seluruh alur `period lock` dan `ExpenseLog` lulus 100% tanpa skip atau assertion yang dilonggarkan.
  2. Seluruh test regresi backend (`pytest`) lulus penuh.
  3. `cd frontend && npx tsc --noEmit && npm run build` selesai dengan exit code 0.
- **Out of scope**: Deployment ke server produksi atau eksekusi `alembic upgrade` pada database live produksi.
