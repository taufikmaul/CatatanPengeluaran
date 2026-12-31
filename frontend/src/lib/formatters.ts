/**
 * Format angka ke format mata uang Rupiah Indonesia (Rp 1.500.000)
 */
export function formatRupiah(amount: number | string | null | undefined): string {
  if (amount === null || amount === undefined || isNaN(Number(amount))) {
    return "Rp 0";
  }
  const num = Math.round(Number(amount));
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(num);
}

function formatIdDecimal(val: number, maxDecimals: number = 2): string {
  const fixed = val.toFixed(maxDecimals);
  const trimmed = fixed.replace(/\.?0+$/, "");
  return trimmed.replace(".", ",");
}

/**
 * Format nominal Rupiah secara ringkas khas Indonesia agar nyaman di layar mobile.
 * Contoh:
 * - 1.000.000 -> Rp 1jt
 * - 100.000 -> Rp 100rb
 * - 1.200.200 -> Rp 1,2jt 200prk
 * - 52.180.000 -> Rp 52,18jt
 * - 12.500 -> Rp 12,5rb
 * - 500 -> Rp 500prk
 */
export function formatRupiahCompact(
  amount: number | string | null | undefined,
  options?: { prefix?: string; maxParts?: number }
): string {
  const prefix = options?.prefix ?? "Rp ";
  const maxParts = options?.maxParts ?? 2;

  if (amount === null || amount === undefined || isNaN(Number(amount))) {
    return `${prefix}0`;
  }

  const rounded = Math.round(Number(amount));
  if (rounded === 0) {
    return `${prefix}0`;
  }

  const sign = rounded < 0 ? "-" : "";
  let rem = Math.abs(rounded);
  const parts: string[] = [];

  if (rem >= 1_000_000_000) {
    const major = Math.floor(rem / 10_000_000) * 10_000_000;
    parts.push(`${formatIdDecimal(major / 1_000_000_000, 2)}M`);
    rem -= major;
  }

  if (rem >= 1_000_000 && parts.length < maxParts) {
    const major = Math.floor(rem / 10_000) * 10_000;
    parts.push(`${formatIdDecimal(major / 1_000_000, 2)}jt`);
    rem -= major;
  }

  if (rem >= 1_000 && parts.length < maxParts) {
    if (rem % 1_000 === 0 || (rem < 100_000 && rem % 500 === 0)) {
      parts.push(`${formatIdDecimal(rem / 1_000, 1)}rb`);
      rem = 0;
    } else {
      const rbWhole = Math.floor(rem / 1_000);
      parts.push(`${rbWhole.toLocaleString("id-ID")}rb`);
      rem -= rbWhole * 1_000;
    }
  }

  if (rem > 0 && parts.length < maxParts) {
    parts.push(`${rem}prk`);
  }

  if (parts.length === 0) {
    parts.push(`${Math.abs(rounded).toLocaleString("id-ID")}`);
  }

  return `${sign}${prefix}${parts.join(" ")}`;
}

const SHORT_UNIT_MAP: Record<string, string> = {
  kilogram: "kg",
  kilograms: "kg",
  kg: "kg",
  gram: "gr",
  grams: "gr",
  gr: "gr",
  g: "gr",
  liter: "L",
  liters: "L",
  ltr: "L",
  l: "L",
  mililiter: "ml",
  milliliter: "ml",
  ml: "ml",
  pieces: "pcs",
  piece: "pcs",
  pcs: "pcs",
  buah: "pcs",
  bungkus: "bks",
  bks: "bks",
  botol: "btl",
  btl: "btl",
  kaleng: "klg",
  klg: "klg",
  karton: "dus",
  kartons: "dus",
  dus: "dus",
  karung: "krg",
  krg: "krg",
  lembar: "lbr",
  lbr: "lbr",
  paket: "pkt",
  pkt: "pkt",
  sachet: "sct",
  sct: "sct",
  potong: "ptg",
  slice: "ptg",
  ekor: "ekr",
  lusin: "lsn",
  kotak: "ktk",
};

/**
 * Singkat nama satuan barang/stok agar hemat ruang di kartu mobile & badge QR.
 */
export function formatUnitShort(unit: string | null | undefined): string {
  const cleaned = String(unit || "").trim();
  if (!cleaned) return "pcs";
  const mapped = SHORT_UNIT_MAP[cleaned.toLowerCase()];
  return mapped || cleaned;
}

/**
 * Format angka harga satuan kecil (seperti harga per Gram/ml) dengan presisi desimal bila diperlukan.
 */
export function formatUnitRupiah(amount: number | string | null | undefined): string {
  if (amount === null || amount === undefined || isNaN(Number(amount))) {
    return "Rp 0";
  }
  const num = Number(amount);
  const abs = Math.abs(num);
  const maxDigits =
    abs === 0 ? 0 : abs < 1 ? 4 : abs < 1000 || Math.abs(num - Math.round(num)) >= 0.005 ? 2 : 0;
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDigits,
  }).format(num);
}

/**
 * Format tanggal ISO (2026-10-22) ke format bahasa Indonesia (22 Okt 2026)
 */
export function formatDateId(dateStr: string | null | undefined, includeDay: boolean = false): string {
  if (!dateStr) return "-";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;

    const options: Intl.DateTimeFormatOptions = {
      day: "numeric",
      month: "short",
      year: "numeric",
      ...(includeDay ? { weekday: "short" } : {}),
    };
    return new Intl.DateTimeFormat("id-ID", options).format(d);
  } catch {
    return dateStr;
  }
}

/**
 * Format tanggal dan waktu ISO ke format bahasa Indonesia (3 Des 2026, 14:30)
 */
export function formatDateTimeId(dateStr: string | null | undefined, includeDay: boolean = false): string {
  if (!dateStr) return "-";
  const cleaned = String(dateStr).trim();
  if (!cleaned || cleaned === "-") return "-";
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    return formatDateId(cleaned, includeDay);
  }
  try {
    const normalized = cleaned.includes(" ") && !cleaned.includes("T") ? cleaned.replace(" ", "T") : cleaned;
    const d = new Date(normalized);
    if (isNaN(d.getTime())) return dateStr;
    const datePart = new Intl.DateTimeFormat("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      ...(includeDay ? { weekday: "short" } : {}),
    }).format(d);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${datePart}, ${hh}:${mm}`;
  } catch {
    return dateStr;
  }
}

/**
 * Konversi Date/string ISO menjadi nilai <input type="datetime-local"> (YYYY-MM-DDTHH:mm)
 */
export function toLocalDateTimeInputValue(raw?: Date | string | null): string {
  if (typeof raw === "string" && raw.trim()) {
    const cleaned = raw.trim().replace(" ", "T");
    const m = cleaned.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/);
    if (m && !cleaned.endsWith("Z") && !/[+-]\d{2}:?\d{2}$/.test(cleaned)) {
      return m[1];
    }
    const parsed = new Date(cleaned);
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const mo = String(parsed.getMonth() + 1).padStart(2, "0");
      const day = String(parsed.getDate()).padStart(2, "0");
      const hh = String(parsed.getHours()).padStart(2, "0");
      const mm = String(parsed.getMinutes()).padStart(2, "0");
      return `${y}-${mo}-${day}T${hh}:${mm}`;
    }
  }
  const d = raw instanceof Date && !isNaN(raw.getTime()) ? raw : new Date();
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${mo}-${day}T${hh}:${mm}`;
}

/**
 * Format Date object ke string ISO format YYYY-MM-DD
 */
export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Format kuantitas tanpa nol desimal berlebih (mis. 1.00 -> "1", 2.5 -> "2,5")
 */
export function formatQty(value: number | string | null | undefined): string {
  const num = Number(value ?? 1);
  if (!Number.isFinite(num)) return "1";
  return new Intl.NumberFormat("id-ID", {
    maximumFractionDigits: 2,
  }).format(num);
}

/**
 * Dapatkan warna badge untuk kategori pengeluaran
 */
export function getCategoryColor(category: string): { bg: string; text: string; border: string } {
  const cat = (category || "").toLowerCase();
  if (cat.includes("bahan")) {
    return {
      bg: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
      text: "text-amber-800 dark:text-amber-300",
      border: "border-amber-200 dark:border-amber-800/70",
    };
  }
  if (cat.includes("kemasan") || cat.includes("packaging")) {
    return {
      bg: "bg-sky-50 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
      text: "text-sky-800 dark:text-sky-300",
      border: "border-sky-200 dark:border-sky-800/70",
    };
  }
  if (cat.includes("operasional")) {
    return {
      bg: "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]",
      text: "text-[var(--brand-soft-ink)]",
      border: "border-[var(--brand-soft-border)]",
    };
  }
  if (cat.includes("alat") || cat.includes("peralatan")) {
    return {
      bg: "bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)]",
      text: "text-[var(--signal-talangan)]",
      border: "border-[var(--signal-talangan-border)]",
    };
  }
  if (cat.includes("gaji") || cat.includes("sdm") || cat.includes("upah") || cat.includes("payroll")) {
    return {
      bg: "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]",
      text: "text-[var(--signal-unpaid)]",
      border: "border-[var(--signal-unpaid-border)]",
    };
  }
  if (cat.includes("marketing") || cat.includes("iklan") || cat.includes("promosi")) {
    return {
      bg: "bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300",
      text: "text-rose-800 dark:text-rose-300",
      border: "border-rose-200 dark:border-rose-800/70",
    };
  }
  if (cat.includes("sewa")) {
    return {
      bg: "bg-violet-50 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300",
      text: "text-violet-800 dark:text-violet-300",
      border: "border-violet-200 dark:border-violet-800/70",
    };
  }
  if (cat.includes("software") || cat.includes("aplikasi") || cat.includes("it") || cat.includes("cloud")) {
    return {
      bg: "bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)]",
      text: "text-[var(--signal-transfer)]",
      border: "border-[var(--signal-transfer-border)]",
    };
  }
  if (cat.includes("maintenance") || cat.includes("servis") || cat.includes("service") || cat.includes("perawatan")) {
    return {
      bg: "bg-orange-50 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300",
      text: "text-orange-800 dark:text-orange-300",
      border: "border-orange-200 dark:border-orange-800/70",
    };
  }
  return {
    bg: "bg-[var(--ledger-recessed)] text-[var(--ledger-ink)]",
    text: "text-[var(--ledger-ink)]",
    border: "border-[color:var(--ledger-hairline)]",
  };
}
