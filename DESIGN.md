# DESIGN.md · Catatan Kerja

Dokumen ini mendefinisikan sistem desain resmi untuk aplikasi web **Catatan Kerja**, menggantikan seluruh identitas visual lama menjadi ruang kerja operasional dan pembukuan tim yang terpadu.

## Design Read

> Reading this as: Multi-role operational and financial ledger workspace for Indonesian team operations ("Catatan Kerja"), in an Editorial Paper & Ink style with Forest Emerald accent, dial ENERGY 2 / RHYTHM 2 / MOTION 1.

- **ENERGY 2 (Balanced)**: Tegas, rapi, dan berwibawa seperti buku besar dan catatan operasional profesional. Tidak berlebihan seperti portofolio eksperimental, dan tidak datar/steril seperti templat admin default.
- **RHYTHM 2 (Consistent with intentional breaks)**: Shell navigasi dan tabel ledger terjaga konsisten, sementara ringkasan eksekutif memakai strip asimetris (1 focal cell dominan + kolom pendukung) dan blok akuntansi gelap kontras tinggi agar hierarki angka langsung terbaca.
- **MOTION 1 (Hover, focus, and state feedback only)**: Micro-interaction taktil pada tombol (`ledger-press`), transisi hover halus `150ms cubic-bezier(0.23, 1, 0.32, 1)`, dan penghormatan penuh pada `prefers-reduced-motion`. Tidak ada animasi loop tanpa akhir.

---

## Brand Identity & Logo (`Monogram CK + Lembar Kerja`)

- **Nama Aplikasi**: `Catatan Kerja`
- **Sub-identitas**: `Operasional & Pembukuan` (atau konteks modul aktif)
- **Konsep Logo**:
  - Siluet lembaran buku kerja dengan lipatan sudut kanan atas (dog-ear folio tab) sebagai motif pengenal produk.
  - Monogram geometris `CK` di atas bidang **Forest Emerald** (`#0F6B4E`), di mana kaki vertikal `K` menyatu dengan garis sudut centang pembukuan dan ditopang satu garis dasar buku kerja (*ledger baseline*).
  - Varian warna: `solid` (Forest Emerald `#0F6B4E` + Warm Ivory `#FFFDF9`), `outline` (untuk permukaan gelap atau monokrom), dan `mono` (hitam-putih presisi untuk cetak label thermal QR aset).

---

## Color Palette (WCAG AA Verified, Light & Dark Mode)

Palet dibatasi pada netral kertas-tinta + **1 aksen merek utama (Forest Emerald)** + nada semantik status transaksi yang terkendali.

### Core Neutrals (Warm Ivory Paper & Charcoal Ink)

| Token | Light Mode | Dark Mode | Purpose |
|---|---|---|---|
| `--ledger-canvas` | `#F7F4ED` | `#111518` | Latar utama kanvas kertas hangat (mengurangi silau layar kerja seharian) |
| `--ledger-surface` | `#FFFDF9` | `#181D21` | Permukaan panel, kartu, tabel, sidebar, dan modal |
| `--ledger-recessed` | `#EFEAE0` | `#21282D` | Baris header tabel, tab strip, dan hover permukaan |
| `--ledger-ink` | `#181C24` | `#F2EFE9` | Tinta utama untuk judul, angka Rupiah, dan teks isi (15.5:1+ AA) |
| `--ledger-muted` | `#575D6B` | `#A3ADB8` | Tinta sekunder untuk keterangan, sub-label, dan metadata (6.0:1+ AA) |
| `--ledger-hairline` | `#E2DDD2` | `#2D353C` | Garis pemisah struktural 1px antar baris dan kolom |

### Primary Brand Accent (Forest Emerald)

| Token | Light Mode | Dark Mode | Purpose |
|---|---|---|---|
| `--brand-accent` | `#0F6B4E` | `#157A59` | CTA utama, indikator rute aktif, badge penekanan, fokus aksen (5.3:1+ AA dgn teks putih) |
| `--brand-accent-hover` | `#0B563E` | `#1B926B` | Hover tombol utama |
| `--brand-accent-ink` | `#0F6B4E` | `#5FD0A8` | Teks dan ikon aksen pada permukaan kartu (6.3:1+ AA) |
| `--brand-soft` | `#E6F2ED` | `#162A24` | Latar halus item menu aktif dan sorotan merek |
| `--brand-soft-ink` | `#0B533C` | `#5FD0A8` | Teks pada latar `--brand-soft` (7.8:1+ AA) |

### Functional Status Signals (Hanya untuk Status Transaksi & Peringatan)

| Signal | Light Ink / Soft | Dark Ink / Soft | Meaning |
|---|---|---|---|
| Cleared / Lunas | `#0F6B4E` / `#E6F2ED` | `#5FD0A8` / `#162A24` | Pembayaran lunas, kas masuk, margin ideal |
| Unpaid / Tempo | `#B4232C` / `#FDF0F0` | `#F27B82` / `#2C181A` | Tagihan belum lunas, jatuh tempo terlewati, error |
| Pending / DP / Approval | `#9A5A0A` / `#FEF5E6` | `#F2B45A` / `#2B2214` | DP sebagian, menunggu persetujuan, peringatan |
| Talangan / Reimburse | `#5C3D99` / `#F3EFFB` | `#B69DF8` / `#211B30` | Dana talangan karyawan menunggu penggantian |
| Transfer / Aset | `#2B547E` / `#EDF3F9` | `#78AEE6` / `#18222C` | Pemindahan dana antar rekening dan aset tetap |

---

## Typography

- **UI & Headings**: `'Plus Jakarta Sans'` (dirancang oleh tipografer Indonesia untuk keterbacaan Bahasa Indonesia dan keseimbangan angka pada kepadatan tabel).
- **Ledger Codes, Invoice & Numeric Alignment**: `'IBM Plex Mono'` dan `font-variant-numeric: tabular-nums` agar nominal Rupiah, kode akun COA, dan nomor nota sejajar rapi secara vertikal.
- **Typographic Restraint**: Hindari huruf kapital penuh dengan spasi lebar dekoratif pada judul besar; gunakan kalimat natural (*sentence case*) atau penekanan bobot `font-semibold` / `font-bold`.

---

## Structural Rules & Purpose Commitments

1. **Hairline Over Heavy Shadows (R-12)**: Gunakan garis batas 1px (`--ledger-hairline`) untuk memisahkan struktur; bayangan hanya dipakai pada elemen melayang (popover, dropdown, dialog, floating action button).
2. **One Focal Point Per Screen**: Pada Overview, strip angka utama menonjolkan total pengeluaran & kas lunas beserta konteks periode; pada panel akuntansi, blok SAK EMKM bertindak sebagai jangkar visual kontras tinggi.
3. **Header Alignment**: `SidebarHeader` dan `DashboardHeader` terkunci pada tinggi `h-16` (`64px`) agar garis horizontal bertemu presisi tanpa patahan.
4. **Full Dark & Light Parity (R-34)**: Seluruh komponen inti (termasuk grafik Recharts, tooltip, modal, kartu cetak, dan tampilan mobile) memakai token warna semantik agar tetap terbaca jelas di kedua tema.
5. **No Decorative Emoji & No Em Dash (R-02, R-04)**: Ganti emoji dekoratif pada badge peran dan judul panel dengan ikon vektor relevan serta tanda baca titik tengah (`·`) atau titik dua (`:`).
