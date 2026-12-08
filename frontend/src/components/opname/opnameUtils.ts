export const RETURN_REASON_CHIPS = [
  "Basi / Expired",
  "Rusak Display",
  "Salah Display",
  "Turun Kualitas",
  "Lainnya",
] as const;

export const STOREFRONT_UNIT_OPTIONS = ["pcs", "slice", "box"] as const;

export interface StorefrontCategoryTheme {
  cardClass: string;
  badgeClass: string;
  titleClass: string;
  metaClass: string;
  dividerClass: string;
  borderClass: string;
  chipIdleClass: string;
  chipActiveClass: string;
}

const CATEGORY_THEME_LIST: readonly StorefrontCategoryTheme[] = [
  // 0: Peach (Dessert Box Mini)
  {
    cardClass: "bg-[var(--cat-peach-bg)] border-[var(--cat-peach-border)]",
    badgeClass:
      "bg-[var(--cat-peach-badge)] border-[var(--cat-peach-border)] text-[var(--cat-peach-ink)]",
    titleClass: "text-[var(--cat-peach-ink)]",
    metaClass: "text-[var(--cat-peach-meta)]",
    dividerClass: "border-[var(--cat-peach-border)]",
    borderClass: "border-[var(--cat-peach-border)]",
    chipIdleClass:
      "bg-[var(--cat-peach-bg)] border-[var(--cat-peach-border)] text-[var(--cat-peach-ink)] hover:bg-[var(--cat-peach-badge)]",
    chipActiveClass:
      "bg-[var(--cat-peach-ink)] border-[var(--cat-peach-ink)] text-[var(--cat-peach-active-ink)]",
  },
  // 1: Butter (Soft Cookies)
  {
    cardClass: "bg-[var(--cat-butter-bg)] border-[var(--cat-butter-border)]",
    badgeClass:
      "bg-[var(--cat-butter-badge)] border-[var(--cat-butter-border)] text-[var(--cat-butter-ink)]",
    titleClass: "text-[var(--cat-butter-ink)]",
    metaClass: "text-[var(--cat-butter-meta)]",
    dividerClass: "border-[var(--cat-butter-border)]",
    borderClass: "border-[var(--cat-butter-border)]",
    chipIdleClass:
      "bg-[var(--cat-butter-bg)] border-[var(--cat-butter-border)] text-[var(--cat-butter-ink)] hover:bg-[var(--cat-butter-badge)]",
    chipActiveClass:
      "bg-[var(--cat-butter-ink)] border-[var(--cat-butter-ink)] text-[var(--cat-butter-active-ink)]",
  },
  // 2: Rose (Cake Ready)
  {
    cardClass: "bg-[var(--cat-rose-bg)] border-[var(--cat-rose-border)]",
    badgeClass:
      "bg-[var(--cat-rose-badge)] border-[var(--cat-rose-border)] text-[var(--cat-rose-ink)]",
    titleClass: "text-[var(--cat-rose-ink)]",
    metaClass: "text-[var(--cat-rose-meta)]",
    dividerClass: "border-[var(--cat-rose-border)]",
    borderClass: "border-[var(--cat-rose-border)]",
    chipIdleClass:
      "bg-[var(--cat-rose-bg)] border-[var(--cat-rose-border)] text-[var(--cat-rose-ink)] hover:bg-[var(--cat-rose-badge)]",
    chipActiveClass:
      "bg-[var(--cat-rose-ink)] border-[var(--cat-rose-ink)] text-[var(--cat-rose-active-ink)]",
  },
  // 3: Lavender (Petite Cake)
  {
    cardClass: "bg-[var(--cat-lavender-bg)] border-[var(--cat-lavender-border)]",
    badgeClass:
      "bg-[var(--cat-lavender-badge)] border-[var(--cat-lavender-border)] text-[var(--cat-lavender-ink)]",
    titleClass: "text-[var(--cat-lavender-ink)]",
    metaClass: "text-[var(--cat-lavender-meta)]",
    dividerClass: "border-[var(--cat-lavender-border)]",
    borderClass: "border-[var(--cat-lavender-border)]",
    chipIdleClass:
      "bg-[var(--cat-lavender-bg)] border-[var(--cat-lavender-border)] text-[var(--cat-lavender-ink)] hover:bg-[var(--cat-lavender-badge)]",
    chipActiveClass:
      "bg-[var(--cat-lavender-ink)] border-[var(--cat-lavender-ink)] text-[var(--cat-lavender-active-ink)]",
  },
  // 4: Cocoa (Fudgy Brownie)
  {
    cardClass: "bg-[var(--cat-cocoa-bg)] border-[var(--cat-cocoa-border)]",
    badgeClass:
      "bg-[var(--cat-cocoa-badge)] border-[var(--cat-cocoa-border)] text-[var(--cat-cocoa-ink)]",
    titleClass: "text-[var(--cat-cocoa-ink)]",
    metaClass: "text-[var(--cat-cocoa-meta)]",
    dividerClass: "border-[var(--cat-cocoa-border)]",
    borderClass: "border-[var(--cat-cocoa-border)]",
    chipIdleClass:
      "bg-[var(--cat-cocoa-bg)] border-[var(--cat-cocoa-border)] text-[var(--cat-cocoa-ink)] hover:bg-[var(--cat-cocoa-badge)]",
    chipActiveClass:
      "bg-[var(--cat-cocoa-ink)] border-[var(--cat-cocoa-ink)] text-[var(--cat-cocoa-active-ink)]",
  },
  // 5: Pistachio (Baked Cheese Cake)
  {
    cardClass: "bg-[var(--cat-pistachio-bg)] border-[var(--cat-pistachio-border)]",
    badgeClass:
      "bg-[var(--cat-pistachio-badge)] border-[var(--cat-pistachio-border)] text-[var(--cat-pistachio-ink)]",
    titleClass: "text-[var(--cat-pistachio-ink)]",
    metaClass: "text-[var(--cat-pistachio-meta)]",
    dividerClass: "border-[var(--cat-pistachio-border)]",
    borderClass: "border-[var(--cat-pistachio-border)]",
    chipIdleClass:
      "bg-[var(--cat-pistachio-bg)] border-[var(--cat-pistachio-border)] text-[var(--cat-pistachio-ink)] hover:bg-[var(--cat-pistachio-badge)]",
    chipActiveClass:
      "bg-[var(--cat-pistachio-ink)] border-[var(--cat-pistachio-ink)] text-[var(--cat-pistachio-active-ink)]",
  },
  // 6: Mint (Mille Crepes)
  {
    cardClass: "bg-[var(--cat-mint-bg)] border-[var(--cat-mint-border)]",
    badgeClass:
      "bg-[var(--cat-mint-badge)] border-[var(--cat-mint-border)] text-[var(--cat-mint-ink)]",
    titleClass: "text-[var(--cat-mint-ink)]",
    metaClass: "text-[var(--cat-mint-meta)]",
    dividerClass: "border-[var(--cat-mint-border)]",
    borderClass: "border-[var(--cat-mint-border)]",
    chipIdleClass:
      "bg-[var(--cat-mint-bg)] border-[var(--cat-mint-border)] text-[var(--cat-mint-ink)] hover:bg-[var(--cat-mint-badge)]",
    chipActiveClass:
      "bg-[var(--cat-mint-ink)] border-[var(--cat-mint-ink)] text-[var(--cat-mint-active-ink)]",
  },
  // 7: Sky (Dubai)
  {
    cardClass: "bg-[var(--cat-sky-bg)] border-[var(--cat-sky-border)]",
    badgeClass:
      "bg-[var(--cat-sky-badge)] border-[var(--cat-sky-border)] text-[var(--cat-sky-ink)]",
    titleClass: "text-[var(--cat-sky-ink)]",
    metaClass: "text-[var(--cat-sky-meta)]",
    dividerClass: "border-[var(--cat-sky-border)]",
    borderClass: "border-[var(--cat-sky-border)]",
    chipIdleClass:
      "bg-[var(--cat-sky-bg)] border-[var(--cat-sky-border)] text-[var(--cat-sky-ink)] hover:bg-[var(--cat-sky-badge)]",
    chipActiveClass:
      "bg-[var(--cat-sky-ink)] border-[var(--cat-sky-ink)] text-[var(--cat-sky-active-ink)]",
  },
];

const KNOWN_CATEGORY_INDEX: Record<string, number> = {
  "dessert box mini": 0,
  "soft cookies": 1,
  "cake ready": 2,
  "petite cake": 3,
  "fudgy brownie": 4,
  "baked cheese cake": 5,
  "mille crepes": 6,
  dubai: 7,
};

/**
 * Mengembalikan tema warna pastel lembut yang konsisten per kategori etalase,
 * dengan fallback deterministik jika kategori baru ditambahkan di masa depan.
 */
export function getStorefrontCategoryTheme(category: string): StorefrontCategoryTheme {
  const key = (category || "").trim().toLowerCase();
  if (key in KNOWN_CATEGORY_INDEX) {
    return CATEGORY_THEME_LIST[KNOWN_CATEGORY_INDEX[key]];
  }
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return CATEGORY_THEME_LIST[hash % CATEGORY_THEME_LIST.length];
}

export function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return getTodayIsoLocal();
  }
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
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

export function hasMeaningfulOpnameDraft(draft: OpnameLocalDraft | null): boolean {
  if (!draft || !draft.lines) return false;
  if ((draft.notes || "").trim() !== "") return true;
  return Object.values(draft.lines).some(
    (patch) =>
      patch.closing_physical_qty !== null ||
      (patch.in_qty || 0) > 0 ||
      (patch.return_qty || 0) > 0 ||
      (patch.out_qty || 0) > 0 ||
      (patch.return_reason || "").trim() !== "" ||
      (patch.notes || "").trim() !== ""
  );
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
