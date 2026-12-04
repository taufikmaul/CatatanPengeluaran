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
 * Dapatkan warna badge untuk kategori pengeluaran
 */
export function getCategoryColor(category: string): { bg: string; text: string; border: string } {
  const cat = (category || "").toLowerCase();
  if (cat.includes("bahan")) {
    return { bg: "bg-amber-50 text-amber-700", text: "text-amber-700", border: "border-amber-200" };
  }
  if (cat.includes("kemasan") || cat.includes("packaging")) {
    return { bg: "bg-blue-50 text-blue-700", text: "text-blue-700", border: "border-blue-200" };
  }
  if (cat.includes("operasional")) {
    return { bg: "bg-emerald-50 text-emerald-700", text: "text-emerald-700", border: "border-emerald-200" };
  }
  if (cat.includes("alat") || cat.includes("peralatan")) {
    return { bg: "bg-purple-50 text-purple-700", text: "text-purple-700", border: "border-purple-200" };
  }
  if (cat.includes("gaji") || cat.includes("sdm") || cat.includes("upah") || cat.includes("payroll")) {
    return { bg: "bg-rose-50 text-rose-700", text: "text-rose-700", border: "border-rose-200" };
  }
  if (cat.includes("marketing") || cat.includes("iklan") || cat.includes("promosi")) {
    return { bg: "bg-pink-50 text-pink-700", text: "text-pink-700", border: "border-pink-200" };
  }
  if (cat.includes("sewa")) {
    return { bg: "bg-violet-50 text-violet-700", text: "text-violet-700", border: "border-violet-200" };
  }
  if (cat.includes("software") || cat.includes("aplikasi") || cat.includes("it") || cat.includes("cloud")) {
    return { bg: "bg-cyan-50 text-cyan-700", text: "text-cyan-700", border: "border-cyan-200" };
  }
  if (cat.includes("maintenance") || cat.includes("servis") || cat.includes("service") || cat.includes("perawatan")) {
    return { bg: "bg-orange-50 text-orange-700", text: "text-orange-700", border: "border-orange-200" };
  }
  return { bg: "bg-slate-100 text-slate-700", text: "text-slate-700", border: "border-slate-200" };
}
