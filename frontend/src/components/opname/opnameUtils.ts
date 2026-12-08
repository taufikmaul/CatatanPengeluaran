export const RETURN_REASON_CHIPS = [
  "Basi / Expired",
  "Rusak Display",
  "Salah Display",
  "Turun Kualitas",
  "Lainnya",
] as const;

export const STOREFRONT_UNIT_OPTIONS = ["pcs", "slice", "box"] as const;

export function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatOpnameQty(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return "-";
  const num = Number(val);
  return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(/\.0$/, "");
}

/**
 * Selaras dengan guardrail backend: selisih ekstrem bila |selisih| >= 5 DAN > 30% dari max(expected, 1).
 */
export function isExtremeVariance(expectedQty: number, varianceQty: number): boolean {
  const absVar = Math.abs(varianceQty);
  const base = Math.max(expectedQty, 1);
  return absVar >= 5 && absVar > 0.3 * base;
}

export interface OpnameDraftLinePatch {
  opening_qty?: number;
  in_qty: number;
  return_qty: number;
  return_reason: string;
  out_qty: number;
  closing_physical_qty: number | null;
  is_anomaly_confirmed: boolean;
  notes: string;
}

export interface OpnameLocalDraft {
  opname_date: string;
  updated_at: string;
  performed_by: string;
  notes: string;
  lines: Record<number, OpnameDraftLinePatch>;
}

export function getOpnameDraftStorageKey(opnameDate: string): string {
  return `opname_draft_${opnameDate}`;
}

export function readOpnameDraft(opnameDate: string): OpnameLocalDraft | null {
  if (typeof window === "undefined" || !opnameDate) return null;
  try {
    const raw = window.localStorage.getItem(getOpnameDraftStorageKey(opnameDate));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OpnameLocalDraft;
    if (!parsed || parsed.opname_date !== opnameDate || !parsed.lines) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeOpnameDraft(draft: OpnameLocalDraft): void {
  if (typeof window === "undefined" || !draft.opname_date) return;
  try {
    window.localStorage.setItem(getOpnameDraftStorageKey(draft.opname_date), JSON.stringify(draft));
  } catch {
    // Abaikan kuota penuh / private browsing agar form tetap berjalan lancar
  }
}

export function clearOpnameDraft(opnameDate: string): void {
  if (typeof window === "undefined" || !opnameDate) return;
  try {
    window.localStorage.removeItem(getOpnameDraftStorageKey(opnameDate));
  } catch {
    // Abaikan jika storage diblokir
  }
}

export function extractOpnameErrorMessage(err: unknown, fallback: string): string {
  const anyErr = err as {
    response?: { data?: { detail?: unknown; message?: string } };
    message?: string;
  };
  const detail = anyErr?.response?.data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const msgs = detail
      .map((item) => (typeof item === "object" && item && "msg" in item ? String(item.msg) : String(item)))
      .filter(Boolean);
    if (msgs.length > 0) return msgs.join("; ");
  }
  if (typeof anyErr?.response?.data?.message === "string" && anyErr.response.data.message.trim()) {
    return anyErr.response.data.message;
  }
  if (typeof anyErr?.message === "string" && anyErr.message.trim()) {
    return anyErr.message;
  }
  return fallback;
}
