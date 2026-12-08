# PRD: Modul Catatan Produksi, Stok Base Cake & Agentic Kitchen Assistant (Historycake)

**Dokumen:** Product Requirements Document (PRD)  
**Target Codebase:** `CatatanPengeluaran` (Backend FastAPI + PostgreSQL/Alembic + Hermes Telegram Agent + Frontend React/TypeScript)  
**Status:** Draft Final Siap Implementasi (Hasil Konsultasi & Audit File Produksi Eksisting)  
**Tanggal:** 2026-12-07

---

## 1. Introduction / Overview

Saat ini pencatatan produksi harian dapur Historycake masih dilakukan secara manual pada file spreadsheet multi-tab (`DASHBOARD`, `Cake Ready`, `Dessert Box, Brownies, Cookies,`, `Cake Stock `, `Custom`, serta 4 sheet tersembunyi `Helper`, `DropdownBahan`, `DropdownProduk`, dan `DropdownVarian`).

Dari hasil audit workbook produksi November 2026 ditemukan empat masalah struktural utama:

1. **Formula rapuh dan tidak sinkron (silent calculation drift):**
   - Pada `DASHBOARD`, sel total `H7` (`Strawberry Cheese`) menjumlahkan `'Cake Ready'!AK8 + Custom!AH7` (mengambil baris `Vanilla Cheese` di sheet `Custom`, bukan baris `Strawberry Cheese`), dan `H8` (`Red Velvet`) ikut bergeser mengambil angka `Strawberry Cheese` (`140`).
   - Pada `Cake Ready`, rumus total harian (`C47:AG47`) berhenti di baris `30` (melewatkan `Short Mini Cake` lain, `Tall Cake`, dan `Decoracake`), beberapa sel total (`W47`, `X47`, `Y47`) tertimpa angka statis, dan `AH47` melewatkan `Decoracake`.
   - Pada `Cake Stock `, rumus total `Red Velvet` (`C37:AG37`) hanya menjumlahkan `C32:C35` sehingga melewatkan ukuran utama (`12 cm pendek` `230` pcs dan `12 cm tinggi` `135` pcs), sementara sel `Cake Stock !U15` dan `Dessert Box!U17` tertimpa huruf `'d'`.
   - Produk baru di lapangan (`Petite`: `Dubai Chewy`, `Strawberry Shortcake`, `Choco Berry`, dll., serta `Brownies Dubai`) belum terpetakan di `DASHBOARD`.
2. **Stok base cake (`Cake Stock`) belum terhubung ke pemakaian:** Produksi base sponge cake (`prepared`) dicatat terpisah dari pemakaiannya saat dekorasi `Cake Ready` maupun pesanan `Custom` (di Excel, sheet `Custom` bahkan belum mencatat ukuran loyang sehingga mustahil menghitung pengurangan base cake secara akurat).
3. **Tidak ada pelacakan produk gagal/rusak (`reject`):** Hanya ada angka output tunggal per tanggal tanpa keterangan unit bantat, gosong, atau gagal dekor serta penyebabnya.
4. **Terputus dari ekosistem `CatatanPengeluaran`:** Sistem sudah memiliki katalog [`MenuProduct`](../../app/models/menu_product.py) (`finished` & `prepared`), BOM [`MenuIngredient`](../../app/models/menu_product.py) ke `MasterItem`, data penjualan POS [`IncomingTransaction`](../../app/models/incoming_transaction.py), [`InventoryOpname`](../../app/models/inventory_opname.py), bot Telegram **Hermes** ([`app/agent/hermes.py`](../../app/agent/hermes.py)), dan **AI Financial Chat** ([`app/services/ai_chat_tools.py`](../../app/services/ai_chat_tools.py)). Namun kepingan produksi harian di antara pembelian bahan baku dan penjualan POS belum tersedia.

Modul **Catatan Produksi** menghadirkan pengalaman input termudah bagi **Staf Dapur via Telegram (Hermes Agent)** sebagai jalur utama (teks bebas, voice note, atau foto papan tulis/nota dapur dengan pola konfirmasi draft), dilengkapi **Web Dashboard** untuk rekap, edit, kontrol saldo `Cake Stock`, analitik produksi vs penjualan POS, estimasi pemakaian bahan baku teoritis, serta tool read-only di AI Financial Chat.

---

## 2. Goals

- Menggantikan 100% spreadsheet produksi harian (5 tab utama dan 4 tab helper) dengan modul terintegrasi di `CatatanPengeluaran` yang bebas error formula.
- Memangkas friksi input staf dapur melalui **Hermes Telegram Agent** (natural text, voice note, foto catatan dapur) dengan akurasi parsing katalog dan konfirmasi Human-in-the-Loop sebelum data tersimpan.
- Menghadirkan kontrol stok base cake (`Cake Stock`) secara real-time berdasarkan **rasa dan ukuran loyang**, yang otomatis bertambah saat baking (`prepared`) dan otomatis berkurang saat dipakai untuk `Cake Ready` atau `Custom`.
- Mencatat unit produksi bermasalah (`qty_reject` beserta alasan) terpisah dari unit layak jual (`qty_good`), namun tetap memperhitungkan konsumsi base cake dan bahan baku dari unit yang gagal tersebut.
- Menghubungkan output produksi dengan katalog `MenuProduct`, pemakaian bahan teoritis (`MenuIngredient` / `MasterItem`), dan realisasi penjualan POS (`IncomingTransaction`).
- Menyediakan skrip migrasi sekali jalan untuk mengimpor data historis dari file Excel produksi eksisting secara aman.

---

## 3. User Stories

### US-001: Skema Database Produksi, Ledger Base Cake & Migrasi Alembic
**Description:** As a developer, I want deterministic SQLAlchemy models and Alembic migrations for production entries, base cake stock ledger, and reject records so all production data is persisted safely in PostgreSQL.

**Acceptance Criteria:**
- [ ] Tabel `production_batches`, `production_entries`, `base_cake_stock_ledger`, dan `custom_cake_base_mappings` dibuat melalui migrasi Alembic resmi (`alembic upgrade head` dan `alembic downgrade -1` berjalan bersih).
- [ ] Setiap model memiliki type hints lengkap, indeks pada kolom `production_date`, `stream_type`, `menu_product_id`, dan foreign key valid.
- [ ] Unit test `pytest` untuk pembuatan model dan relasi lulus.

### US-002: Sinkronisasi Katalog Menu (`Cake Stock`, `Cake Ready`, `Custom`, `Batch Pastry`)
**Description:** As an Admin, I want every production item (base cake, ready cake, custom flavor/size, dessert box, cookies, brownies, baked cheese, petite) mapped cleanly to `MenuProduct` (`prepared` vs `finished`) so stock deduction and theoretical material cost work automatically.

**Acceptance Criteria:**
- [ ] `Cake Stock` (rasa x ukuran) terdaftar sebagai `MenuProduct` dengan `item_type = "prepared"` serta atribut metadata (`base_flavor`, `cake_size`).
- [ ] `Cake Ready` dan `Batch Pastry` (`Dessert Box`, `Soft Cookies`, `Brownies`, `Baked Cheese`, `Petite`) terdaftar sebagai `MenuProduct` (`item_type = "finished"`), dengan `MenuIngredient.sub_menu_id` terhubung ke `Cake Stock` yang sesuai ukuran dan jumlah pemakaiannya.
- [ ] Tersedia tabel/konfigurasi mapping `(custom_flavor, cake_size) -> base_cake_menu_id` untuk pesanan `Custom` agar konsumsi base cake tetap presisi meski nama dekorasi custom bervariasi.
- [ ] Admin dapat menambah, mengubah, dan mengelola mapping di Web (terintegrasi dengan halaman Katalog Menu).

### US-003: Input Produksi & Auto-Deduct Saldo `Cake Stock` (Termasuk `qty_reject`)
**Description:** As a Kitchen Staff or Admin, I want `Cake Ready` and `Custom` entries to automatically deduct the matching `Cake Stock` balance by size and flavor, while tracking good vs reject quantities accurately.

**Acceptance Criteria:**
- [ ] Saat `cake_stock` dicatat: saldo base cake bertambah sebesar `qty_good` (unit `qty_reject` tidak menambah stok siap pakai).
- [ ] Saat `cake_ready` atau `custom` (atau item `batch_pastry` yang memiliki BOM `sub_menu_id`) dicatat: saldo `Cake Stock` yang sesuai ukuran dan rasa berkurang sebesar `(qty_good + qty_reject) * qty_per_unit` secara atomik dalam transaksi DB yang sama.
- [ ] Jika saldo `Cake Stock` menjadi negatif, sistem tetap menyimpan catatan produksi (tidak memblokir dapur), namun menandai entri dengan flag `is_stock_deficit = true` dan mengembalikan status `warning` agar segera direkonsiliasi.
- [ ] Perubahan (edit) atau penghapusan (delete/void) entri produksi otomatis membalik dan menghitung ulang ledger `Cake Stock` serta mencatat jejak audit ke `ExpenseLog` (`entity_type = "production_entry"`).
- [ ] Unit test `pytest` memverifikasi skenario normal, multi-layer (`qty_per_unit > 1`), `qty_reject > 0`, defisit stok, dan rollback edit/delete.

### US-004: Pencatatan Produksi via Hermes Telegram (Teks, Voice Note, Foto)
**Description:** As a Kitchen Staff (`Staf Dapur`), I want to send a casual Telegram text, voice note, or photo of the kitchen production board to Hermes and confirm a structured draft in one tap so logging daily production takes under 30 seconds.

**Acceptance Criteria:**
- [ ] Hermes mengenali pesan di topik khusus produksi (`PRODUKSI_CHAT_ID` / `PRODUKSI_THREAD_IDS`) serta command `/produksi` dan bahasa natural terkait catatan produksi.
- [ ] AI parser (`tool_extract_production`) mendukung teks, transkripsi voice note, dan foto papan tulis/nota kertas, lalu menormalisasi item ke katalog `MenuProduct` / `(flavor, size)`.
- [ ] Hermes memvalidasi draft (`tool_validate_production_draft`): menandai jika ada item `Custom` tanpa ukuran loyang, nama produk tak dikenal, lonjakan qty tidak wajar (> 3x rata-rata 30 hari), atau potensi defisit `Cake Stock`.
- [ ] Draft disimpan di `ConversationSession.pending_action` dengan masa berlaku terkendali; Hermes mengirim preview terstruktur beserta tombol inline Telegram (`[Simpan Produksi]`, `[Edit di Web]`, `[Batal]`).
- [ ] Jika ada item `Custom` tanpa ukuran, Hermes menyediakan tombol cepat pemilihan ukuran (`12cm Pendek`, `14cm`, `16cm`, `18cm`, `20cm`, dll.) atau meminta klarifikasi singkat sebelum menyimpan.
- [ ] Klik ganda pada tombol `[Simpan Produksi]` bersifat idempoten (tidak membuat duplikat batch).

### US-005: Pengingat Proaktif Produksi Harian (Scheduler)
**Description:** As a Kitchen Supervisor / Owner, I want Hermes to send a gentle end-of-day reminder if no production log has been recorded for the day so daily reporting never gets skipped.

**Acceptance Criteria:**
- [ ] Scheduler di `app/scheduler/jobs.py` dapat dikonfigurasi (jam cutoff dan aktif/nonaktif via Pengaturan / env) untuk memeriksa apakah ada `production_entries` pada tanggal hari ini.
- [ ] Jika kosong hingga jam cutoff, bot mengirim 1 pesan pengingat ke topik produksi beserta shortcut cepat untuk input atau menyalin pola produksi hari sebelumnya.

### US-006: Halaman Web Catatan Produksi, Quick Tap Board & AI Smart Paste
**Description:** As a Staff or Admin on the web dashboard, I want a mobile-responsive Production page with quick steppers, yesterday-clone, AI Smart Paste, and live edit/reject controls so I can recap or adjust production without horizontal spreadsheet scrolling.

**Acceptance Criteria:**
- [ ] Rute `/produksi` tersedia di `App.tsx` dan `dashboard-sidebar.tsx` untuk peran `admin`, `admin_input`, `staff` (`Staf Dapur`), dan `warehouse` (`Gudang`).
- [ ] Tersedia 4 segmen tab yang rapi: `Cake Stock`, `Cake Ready`, `Custom`, dan `Dessert Box, Cookies & Petite`.
- [ ] Form input cepat menyediakan stepper `- qty +`, shortcut `+5`, `+10`, `+20`, field opsional `Reject` + alasan reject, serta tombol `Salin Pola Kemarin`.
- [ ] Tersedia AI Smart Paste bar di bagian atas form untuk menempel teks laporan WA/dapur lalu mengisi baris grid preview sebelum disimpan.
- [ ] Memenuhi standar Anti-Slop: tersedia state Loading, Empty (dengan aksi jelas), dan Error (dengan retry), responsif mobile tanpa overflow horizontal, kontras WCAG AA, dan aksesibilitas keyboard.
- [ ] Verify in browser across desktop and mobile breakpoints with zero console errors.

### US-007: Monitor Saldo Stok Base Cake (`Cake Stock` Ledger & Penyesuaian Saldo Awal)
**Description:** As a Kitchen Staff or Admin, I want to see the live stock balance of every `Cake Stock` flavor and size, and record opening balance or manual stock opname adjustments so physical freezer/chiller stock matches system records.

**Acceptance Criteria:**
- [ ] Tab `Saldo Base Cake` menampilkan stok tersedia per rasa x ukuran (`Saldo Awal + Baking Good - Terpakai Cake Ready/Custom +/- Penyesuaian`).
- [ ] Item dengan stok `<= 0` atau defisit ditandai dengan indikator status nyata (`Defisit` / `Menipis`).
- [ ] Admin dan Gudang/Staf yang berwenang dapat melakukan `Penyesuaian Stok / Saldo Awal` (`stock_adjustment` / `opening_balance`) dengan alasan wajib dan jejak audit.
- [ ] Verify in browser.

### US-008: Dashboard Produksi, Analitik Reject, Komparasi POS & Konsumsi Bahan Teoritis
**Description:** As an Owner, I want a Production Dashboard replacing the Excel `DASHBOARD` tab plus POS sales comparison and theoretical ingredient usage so I can spot overproduction, high reject rates, and raw material variance.

**Acceptance Criteria:**
- [ ] Menampilkan agregasi mingguan (`Minggu 1..5`) dan bulanan untuk: `Cake Ready + Custom per Rasa`, `Cake Ready per Jenis`, `Custom per Rasa & Ukuran`, `Cake Stock` masuk vs terpakai, serta `Dessert Box`, `Soft Cookies`, `Brownies`, `Baked Cheese`, dan `Petite`.
- [ ] Menampilkan metrik reject: total unit reject, `Reject Rate %`, alasan reject terbanyak, dan estimasi nilai kerugian HPP dari unit reject.
- [ ] Menampilkan tabel **Produksi vs Penjualan POS** berdasarkan `IncomingTransactionItem` (per periode yang sama) untuk mendeteksi selisih unit produksi layak jual terhadap unit terjual (`Overproduksi / Sisa / Unmapped POS`).
- [ ] Menampilkan tabel **Estimasi Pemakaian Bahan Baku & Kemasan Teoritis** berdasarkan `MenuIngredient` (`MasterItem`), termasuk opsi perbandingan dengan belanja aktual pada periode tersebut.
- [ ] Mendukung ekspor CSV UTF-8 terstruktur.
- [ ] Verify in browser.

### US-009: Integrasi Read-Only Tool Produksi ke AI Financial Chat (`ai_chat_tools.py`)
**Description:** As an Owner, I want to ask AI Financial Chat about daily/weekly production, base cake stock deficits, reject rates, and production vs sales gaps so I get instant, deterministic answers.

**Acceptance Criteria:**
- [ ] Tool `get_production_summary` ditambahkan ke `AI_CHAT_TOOL_SCHEMAS` dan `execute_ai_chat_tool` di `app/services/ai_chat_tools.py`.
- [ ] Output mematuhi Observation Contract (`status`, `period`, `summary`, `data`, `next_actions`) dan bersifat 100% read-only.
- [ ] Seluruh angka berasal dari service layer produksi tanpa halusinasi LLM, dan lolos unit test di `tests/test_ai_chat_tools.py`.

### US-010: Skrip Import Historis dari Excel Produksi
**Description:** As an Admin, I want a reliable import script for the existing multi-sheet production Excel file so historical monthly records (e.g., November 2026) appear in the Production Dashboard without distorting current live `Cake Stock` balances.

**Acceptance Criteria:**
- [ ] Skrip `scripts/import_production_excel.py` (dan/atau endpoint admin opsional) membaca sheet `Cake Ready`, `Cake Stock `, `Custom`, dan `Dessert Box, Brownies, Cookies,`.
- [ ] Mendukung mode `--dry-run`, membersihkan anomali sel non-numerik (seperti sel `'d'` di `U15`/`U17`), memetakan produk ke `MenuProduct`, dan menandai entri `Custom` Excel lama tanpa kolom ukuran sebagai `size_label = "Legacy (Tanpa Ukuran)"`.
- [ ] Secara default mengimpor data historis sebagai `is_historical_backfill = true` (`skip_stock_deduction = true`) sehingga saldo live `Cake Stock` dimulai bersih dari hasil Stock Opname / Saldo Awal tanggal cutover.
- [ ] Lolos unit test `pytest` untuk parsing workbook contoh, deteksi sel corrupt, dan idempotensi import ulang.

---

## 4. Functional Requirements

### A. Taksonomi & Model Data Produksi
- **FR-1:** Sistem harus mendukung 4 jenis aliran produksi (`stream_type`):
  1. `cake_stock` (Base cake setengah jadi / loyang, bertipe `MenuProduct.item_type = "prepared"`).
  2. `cake_ready` (Kue jadi etalase, bertipe `MenuProduct.item_type = "finished"`).
  3. `custom` (Kue pesanan custom berdasarkan `rasa` + `ukuran`, plus catatan dekorasi opsional).
  4. `batch_pastry` (Produk non-cake batch: `Dessert Box`, `Soft Cookies`, `Brownies`, `Baked Cheese`, `Petite`).
- **FR-2:** Setiap baris entri produksi (`production_entries`) wajib menyimpan:
  - `batch_id` (FK ke `production_batches`: `production_date`, `source_channel` (`telegram_text` | `telegram_voice` | `telegram_photo` | `web_quick` | `web_smart_paste` | `excel_import`), `actor`, `msg_link`, `is_historical_backfill`, `notes`)
  - `stream_type`
  - `menu_product_id` (FK ke `menu_products`, nullable untuk fallback item custom/baru dengan penandaan `unmapped`)
  - `product_name_snapshot`, `category_snapshot`, `flavor` (rasa), `size_label` (ukuran)
  - `qty_good` (numeric >= 0), `qty_reject` (numeric >= 0, dengan constraint `qty_good + qty_reject > 0`)
  - `reject_reason` (nullable), `notes` (nullable)
  - `is_stock_deficit` (boolean, true jika transaksi menyebabkan saldo `Cake Stock` terkait < 0)
- **FR-3:** Sistem harus mewajibkan pengisian `flavor` (rasa) dan `size_label` (ukuran) untuk entri `custom` baru (kecuali data impor historis `is_historical_backfill = true`).

### B. Mekanisme Auto-Deduct & Ledger `Cake Stock`
- **FR-4:** Saldo stok `Cake Stock` harus dihitung berdasarkan ledger mutasi (`base_cake_stock_ledger`) dengan `ledger_type`:
  - `production_in`: `+qty_good` dari entri `cake_stock`.
  - `consumption`: `-(qty_good + qty_reject) * qty_per_unit` dari entri `cake_ready`, `custom`, atau `batch_pastry` yang memakai `sub_menu_id` `Cake Stock`.
  - `adjustment`: penambahan/pengurangan manual (`opening_balance` atau koreksi opname fisik).
  - `reversal`: pembalikan otomatis saat entri produksi diubah atau dihapus.
- **FR-5:** Penentuan `Cake Stock` yang dipotong untuk `cake_ready` dan `batch_pastry` harus merujuk pada komponen `MenuIngredient` (`sub_menu_id`) milik `MenuProduct` terkait. Jika suatu `MenuProduct` kategori `Cake Ready` belum memiliki `sub_menu_id` ke `Cake Stock`, sistem harus memberi peringatan `missing_base_mapping` di UI & dashboard agar Admin melengkapi resepnya.
- **FR-6:** Penentuan `Cake Stock` yang dipotong untuk `custom` harus merujuk pada tabel/mapping `custom_cake_base_mappings` (`(custom_flavor, size_label) -> base_cake_menu_id, qty_per_unit`), misalnya `Belgian Choco` + `16 cm` -> `Cake Stock: Coklat - 16 cm` (`1.0` pcs).
- **FR-7:** Apabila sebuah entri `production_entries` di-update atau di-delete, seluruh entri ledger terkait harus dibatalkan/dihitung ulang dalam satu database transaction agar saldo stok tetap deterministik.

### C. Integrasi Reject & Waste (`qty_reject`)
- **FR-8:** Sistem harus memisahkan kalkulasi `qty_good` dan `qty_reject` pada semua laporan.
- **FR-9:** Untuk mencegah pencatatan ganda akuntansi, unit `qty_reject` saat proses produksi (gagal oven/gagal dekor) direkam langsung pada `production_entries` dan dihitung nilai kerugian HPP teoritisnya pada Dashboard Produksi; jika staf juga ingin mencatat barang basi/rusak di etalase pasca-produksi, staf tetap menggunakan `InventoryOpname(adjustment_type="waste_spoilage")` dengan referensi opsional ke produk terkait.

### D. Agentic AI Hermes (Telegram Bot)
- **FR-10:** Tambah intent baru di `app/agent/intent.py` (`CMD_PRODUKSI`, serta deteksi otomatis pesan dari `PRODUKSI_THREAD_IDS`).
- **FR-11:** Hermes harus mengeksekusi pipeline tool terstruktur saat menerima teks, voice note, atau foto papan tulis/nota di topik produksi:
  1. `tool_extract_production`: mengekstrak daftar entri mentah menjadi schema Pydantic tervalidasi.
  2. `tool_match_production_catalog`: mencocokkan nama/alias produk ke `menu_products` dan `custom_cake_base_mappings` secara deterministik (mengembalikan skor kecocokan & flag `unmapped` / `missing_size`).
  3. `tool_validate_production_draft`: mengecek constraint `qty > 0`, anomali lonjakan qty (misal > 3x rata-rata 30 hari terakhir), dan simulasi saldo `Cake Stock` setelah pemotongan.
  4. `tool_commit_production_draft`: menyimpan batch ke database setelah user menekan tombol konfirmasi `[Simpan Produksi]`.
- **FR-12:** Draft sementara wajib disimpan di `ConversationSession.pending_action` (maksimal 5 turn history di konteks sesuai aturan `AGENTS.md`) dengan token `draft_id` unik agar callback Telegram `[Simpan Produksi]` / `[Batal]` / `[Pilih Ukuran]` bersifat idempoten.
- **FR-13:** Pada setiap pesan konfirmasi dari Hermes, bot harus menampilkan ringkasan per kategori, rincian reject (jika ada), daftar `Cake Stock` yang terpotong beserta status peringatan jika ada stok defisit, serta link cepat menuju Web Dashboard untuk edit lanjutan.

### E. Web Dashboard, RBAC & AI Financial Chat
- **FR-14:** Pengaturan Role-Based Access Control (RBAC) mengikuti pola `app/api/deps.py`:
  - `admin` (Owner): akses penuh (input, edit, delete, konfigurasi mapping base cake, analitik HPP/kerugian reject, perbandingan POS, AI Chat, export CSV, import Excel).
  - `admin_input`: input, edit, lihat ledger `Cake Stock` dan laporan qty produksi (tanpa akses hapus permanen jika dibatasi atau ubah konfigurasi sistem).
  - `staff` (`Staf Dapur`) & `warehouse` (`Gudang`): input produksi, edit entri hari berjalan miliknya, lihat saldo `Cake Stock` dan daftar reject (angka biaya HPP/omset tidak ditampilkan atau mengikuti mode proteksi data keuangan).
  - `purchasing`: hanya baca saldo `Cake Stock` dan estimasi pemakaian bahan teoritis (opsional, untuk bantu perencanaan belanja bahan kue).
- **FR-15:** Endpoint REST API berada di bawah prefix `/api/v1/production` (terdaftar di `app/api/router.py`) dengan perlindungan CSRF dan session auth yang sama dengan router lain.
- **FR-16:** Halaman Web `/produksi` harus memiliki AI Smart Paste yang memanggil endpoint `POST /api/v1/production/parse-text` (menggunakan `tool_extract_production` + `tool_match_production_catalog` yang sama dengan Hermes agar tidak ada duplikasi logika parsing).
- **FR-17:** Pada `app/services/ai_chat_tools.py`, tambahkan tool read-only `get_production_summary` dengan parameter opsional `start_date`, `end_date`, `year`, `month`, `stream_type`, dan `keyword` yang mengembalikan ringkasan produksi, reject rate, saldo `Cake Stock` defisit/menipis, perbandingan produksi vs penjualan POS, dan estimasi pemakaian bahan teoritis.

---

## 5. Non-Goals (Out of Scope)

- **Tidak melakukan pemotongan stok gudang bahan baku (`MasterItem`) secara real-time di kartu stok fisik:** Pada fase ini sistem menghitung **estimasi pemakaian bahan baku & kemasan teoritis** dari BOM produksi dan membandingkannya dengan data pembelian/opname, bukan menggantikan sistem inventory ERP multi-gudang penuh.
- **Tidak menulis jurnal akuntansi otomatis (`AccountingEntry`) untuk setiap loyang kue:** Pencatatan jurnal akuntansi tetap mengikuti mekanisme pembelian bahan (`Expense`), penjualan (`IncomingTransaction`), dan `InventoryOpname` yang sudah ada agar tidak merusak laporan SAK EMKM.
- **Tidak memblokir input dapur secara paksa (hard block) ketika saldo `Cake Stock` nol/kurang:** Input tetap diizinkan dengan flag `warning` / `deficit` agar operasional dapur di jam sibuk tidak terhambat.
- **Tidak membangun sistem manajemen shift/absensi karyawan atau kalkulasi upah borongan per kue** di modul ini.

---

## 6. Design Considerations (UX & Anti-Slop)

Sesuai standar `AGENTS.md` (Anti-Slop Mode: `during`):

1. **Prinsip Utama UX:** Hindari tabel matriks 31 kolom horizontal dan hindari dropdown bertingkat 3 level (`Kategori -> Produk -> Varian`) untuk input harian.
2. **Alur Telegram Hermes (Jalur Utama Staf Dapur):**
   - Staf dapur bisa mengirim pesan natural campuran dalam satu chat atau voice note, misalnya:
     `"Hari ini baking coklat 12 pendek 30, 14cm 15. Dekor bogel belgian 10, short mini red velvet 8 reject 1 pecah. Custom tiramisu 16cm 2."`
   - Balasan Hermes ringkas, memakai poin terstruktur tanpa emoji dekoratif berlebihan, menyorot item bermasalah (`reject`) dan status stok base cake dalam satu kartu konfirmasi.
3. **Alur Web Mobile-First (`/produksi`):**
   - **Quick Tap Board:** 4 tab segmen (`Cake Stock`, `Cake Ready`, `Custom`, `Dessert Box & Pastry`). Pada tiap tab, item dikelompokkan per kategori/rasa dengan tombol stepper `- [qty] +`, shortcut `+5`/`+10`, dan toggle ringkas `+ Reject` di baris yang sama.
   - **Smart Paste Bar:** Satu input ringkas di atas board untuk menempel catatan teks dari WhatsApp/dapur, otomatis mengisi baris grid untuk direview sebelum disimpan.
   - **3 UI States Lengkap (R-27):**
     - *Empty state:* Menjelaskan kenapa kosong (misal *"Belum ada catatan produksi tanggal ini"*) disertai tombol aksi langsung (*"Salin Pola Kemarin"* atau *"Tambah Produksi"*).
     - *Loading state:* Skeleton terstruktur sesuai tabel/kartu (bukan spinner kosong di tengah layar).
     - *Error state:* Menampilkan penyebab kegagalan dan tombol *Coba Lagi*.
   - **Aksesibilitas & Responsivitas:** Target sentuh minimal `44px` untuk tombol stepper di HP/tablet dapur, navigasi keyboard lengkap (`Tab`, `Enter`, `Escape` untuk dialog), kontras teks WCAG AA, dan zero horizontal overflow di viewport mobile.

---

## 7. Technical Considerations

### A. Usulan Skema Database Baru (via Alembic)
1. **`production_batches`**:
   - `id`, `production_date` (`Date`, indexed), `source_channel` (`String(30)`), `performed_by` (`String(120)`, nullable), `actor` (`String(100)`), `msg_link` (`Text`, nullable), `is_historical_backfill` (`Boolean`, default `False`), `raw_input_text` (`Text`, nullable), `notes` (`Text`, nullable), `created_at`, `updated_at`.
2. **`production_entries`**:
   - `id`, `batch_id` (FK `production_batches.id` `ON DELETE CASCADE`), `production_date` (`Date`, indexed), `stream_type` (`String(30)`, indexed), `menu_product_id` (FK `menu_products.id` `ON DELETE SET NULL`, nullable, indexed), `product_name_snapshot` (`String(255)`), `category_snapshot` (`String(100)`, nullable), `flavor` (`String(100)`, nullable), `size_label` (`String(60)`, nullable), `qty_good` (`Numeric(12, 2)`), `qty_reject` (`Numeric(12, 2)`, default `0`), `reject_reason` (`String(100)`, nullable), `notes` (`Text`, nullable), `is_stock_deficit` (`Boolean`, default `False`), `created_at`, `updated_at`.
3. **`base_cake_stock_ledger`**:
   - `id`, `base_menu_product_id` (FK `menu_products.id` `ON DELETE CASCADE`, indexed), `production_entry_id` (FK `production_entries.id` `ON DELETE CASCADE`, nullable, indexed), `movement_date` (`Date`, indexed), `ledger_type` (`String(30)`), `delta_qty` (`Numeric(12, 2)`), `notes` (`Text`, nullable), `actor` (`String(100)`), `created_at`.
4. **`custom_cake_base_mappings`**:
   - `id`, `custom_flavor` (`String(100)`), `size_label` (`String(60)`), `base_menu_product_id` (FK `menu_products.id` `ON DELETE CASCADE`), `qty_per_unit` (`Numeric(10, 4)`, default `1.0`), `is_active` (`Boolean`, default `True`), `created_at`, `updated_at` (unique `(custom_flavor, size_label)`).

### B. Integrasi Backend & Service Layer
- Buat service baru `app/services/production_service.py` sebagai single source of truth untuk CRUD batch/entry, kalkulasi saldo `Cake Stock`, auto-deduct atomik, komparasi POS (`IncomingTransactionItem`), dan estimasi pemakaian bahan teoritis (`MenuIngredient` / `MasterItem`).
- Buat service baru `app/services/production_ai_service.py` (atau perluas [`app/services/ai_service.py`](../../app/services/ai_service.py)) untuk ekstraksi teks, suara, dan gambar papan tulis dapur dengan canonicalizer deterministik terhadap DB.
- Perbarui [`app/agent/intent.py`](../../app/agent/intent.py), [`app/agent/tools.py`](../../app/agent/tools.py), [`app/agent/hermes.py`](../../app/agent/hermes.py), [`app/bot/callbacks.py`](../../app/bot/callbacks.py), dan [`app/config.py`](../../app/config.py) (`PRODUKSI_CHAT_ID` / `PRODUKSI_THREAD_IDS`, `PRODUKSI_REMINDER_HOUR`).
- Tambah router baru `app/api/production.py` dan daftarkan di [`app/api/router.py`](../../app/api/router.py):
  - `GET /api/v1/production/batches` & `GET /api/v1/production/entries`
  - `POST /api/v1/production/batches` (simpan batch + auto-deduct atomik)
  - `PUT /api/v1/production/entries/{id}` & `DELETE /api/v1/production/entries/{id}`
  - `POST /api/v1/production/parse-text` (shared parser untuk Web Smart Paste)
  - `GET /api/v1/production/base-stock` & `POST /api/v1/production/base-stock/adjust`
  - `GET /api/v1/production/dashboard` (agregasi mingguan/bulanan, reject, POS vs produksi, bahan teoritis)
  - `GET /api/v1/production/dashboard/export` (CSV UTF-8)
  - `GET / POST / PUT /api/v1/production/custom-mappings`
- Perbarui [`app/services/ai_chat_tools.py`](../../app/services/ai_chat_tools.py) dengan tool `get_production_summary`.
- Tambah skrip migrasi baru `scripts/import_production_excel.py` untuk migrasi data historis Excel.

### C. Pertimbangan Performa & Reliabilitas
- Agregasi saldo `Cake Stock` dihitung menggunakan SQL `SUM(delta_qty)` terindeks per `base_menu_product_id` sehingga cepat untuk ribuan baris transaksi.
- Operasi edit/delete dan auto-deduct menggunakan transaksi database atomik (`async with db.begin():` / unit-of-work SQLAlchemy) serta menghindari N+1 query saat meload `MenuProduct` dan `MenuIngredient`.
- Setiap output tool AI agent mematuhi kontrak deterministik: `status`, `summary`, `data`, `next_actions`.

---

## 8. Success Metrics

- **Kecepatan Input Dapur:** Staf dapur dapat mencatat laporan produksi harian via Telegram (teks/VN/foto) hingga terkonfirmasi dalam waktu kurang dari **45 detik**.
- **Zero Calculation Drift:** 100% angka total mingguan/bulanan, saldo `Cake Stock`, dan persentase reject konsisten antara Dashboard Web, export CSV, dan jawaban AI Chat (0 sel formula rusak atau bergeser).
- **Kelengkapan Pencatatan Size Custom & Reject:** >= 95% entri `Custom` baru mencatat ukuran loyang secara lengkap dan seluruh kegagalan produksi terekam dengan alasan reject.
- **Keterlacakan Gap Produksi vs POS & Bahan:** Owner dapat melihat selisih unit produksi vs penjualan POS dan top pemakaian bahan baku teoritis pada periode berjalan secara langsung tanpa rekap manual Excel.

---

## 9. Open Questions

1. **Aturan pemakaian `Cake Stock` per jenis `Cake Ready`:** Perlu konfirmasi final tabel resep untuk 7 jenis `Cake Ready` (`Bogel Cake`, `Bouquet Cake`, `Lunch Box Cake`, `Short Mini Cake`, `Medium Cake`, `Tall Cake`, `Decoracake`): ukuran `Cake Stock` mana yang dipakai masing-masing jenis (misal `Short Mini Cake` pakai `12 cm pendek` `1` pcs atau `2` layer, `Tall Cake` pakai `12 cm tinggi` atau `2x 12 cm pendek`), serta mapping rasa campuran (misal `Tiramisu Choco` memakai base sponge `Coklat` atau `Vanilla`).
2. **Jam Cutoff Pengingat Harian Hermes:** Pukul berapa jadwal reminder harian (`app/scheduler/jobs.py`) sebaiknya dikirim jika dapur belum input produksi (misal `17:00` atau `20:00` WIB)?
3. **Cutover Saldo Awal `Cake Stock`:** Pada tanggal mulai pemakaian sistem, apakah tim gudang/dapur akan melakukan satu kali input `Saldo Awal` fisik di kulkas/freezer agar saldo awal base cake langsung akurat dari hari pertama?
