import { PurchaseRequestItemFormData, ItemSuggestion } from "@/types";
import { getCategoryFormProfile } from "@/lib/categoryFormConfig";
import { getEffectiveSearchQuery, isSearchTooShort } from "@/lib/searchHighlight";

export const COMMON_REQUEST_UNITS = [
  "Pcs",
  "Box",
  "Kg",
  "Gram",
  "Liter",
  "Pack",
  "Sak",
  "Bungkus",
  "Kaleng",
  "Dus",
  "Botol",
  "Bal",
  "Roll",
  "Lembar",
  "Butir",
  "Ikat",
];

export const UNIT_ALIASES: Record<string, string> = {
  pcs: "Pcs",
  pc: "Pcs",
  buah: "Pcs",
  bh: "Pcs",
  biji: "Pcs",
  box: "Box",
  kotak: "Box",
  kg: "Kg",
  kilo: "Kg",
  kilogram: "Kg",
  g: "Gram",
  gr: "Gram",
  gram: "Gram",
  l: "Liter",
  ltr: "Liter",
  liter: "Liter",
  pack: "Pack",
  pak: "Pack",
  sak: "Sak",
  karung: "Sak",
  bungkus: "Bungkus",
  bks: "Bungkus",
  kaleng: "Kaleng",
  klg: "Kaleng",
  dus: "Dus",
  karton: "Dus",
  ktn: "Dus",
  botol: "Botol",
  btl: "Botol",
  bal: "Bal",
  roll: "Roll",
  rol: "Roll",
  lembar: "Lembar",
  lbr: "Lembar",
  butir: "Butir",
  btr: "Butir",
  ikat: "Ikat",
  ikt: "Ikat",
  lusin: "Lusin",
  lsn: "Lusin",
  pouch: "Pouch",
  set: "Set",
};

export interface ParsedQuickInput {
  itemQuery: string;
  qty: number;
  unit: string | null;
  hasInlineModifier: boolean;
}

export function parseNumericToken(token: string): number {
  const num = parseFloat(token.replace(",", "."));
  return Number.isFinite(num) && num > 0 ? Number(num.toFixed(2)) : 1;
}

/**
 * Memisahkan qty & satuan inline dari input cepat (mis. "3 kg gula pasir", "tepung x5")
 * tanpa memecah nama barang master yang memuat ukuran kemasan (mis. "Gas LPG 12kg").
 */
export function parseInlineQtyAndUnit(
  rawInput: string,
  itemSuggestions: ItemSuggestion[]
): ParsedQuickInput {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { itemQuery: "", qty: 1, unit: null, hasInlineModifier: false };
  }

  const lower = trimmed.toLowerCase();
  const hasDirectSuggestionMatch = itemSuggestions.some(
    (s) =>
      s.item_name.toLowerCase().includes(lower) ||
      (s.aliases && s.aliases.toLowerCase().includes(lower))
  );

  const prefixUnitMatch = trimmed.match(/^(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)\s+(.+)$/);
  if (prefixUnitMatch) {
    const canonicalUnit = UNIT_ALIASES[prefixUnitMatch[2].toLowerCase()];
    const qty = parseNumericToken(prefixUnitMatch[1]);
    if (canonicalUnit && prefixUnitMatch[3].trim()) {
      return {
        itemQuery: prefixUnitMatch[3].trim(),
        qty,
        unit: canonicalUnit,
        hasInlineModifier: true,
      };
    }
  }

  const prefixMulMatch =
    trimmed.match(/^(\d+(?:[.,]\d+)?)\s*[xX*]\s+(.+)$/) ||
    trimmed.match(/^(\d+(?:[.,]\d+)?)[xX]\s+(.+)$/);
  if (prefixMulMatch && prefixMulMatch[2].trim()) {
    return {
      itemQuery: prefixMulMatch[2].trim(),
      qty: parseNumericToken(prefixMulMatch[1]),
      unit: null,
      hasInlineModifier: true,
    };
  }

  const prefixNumMatch = trimmed.match(/^(\d+(?:[.,]\d+)?)\s+(.+)$/);
  if (prefixNumMatch) {
    const qty = parseNumericToken(prefixNumMatch[1]);
    const rest = prefixNumMatch[2].trim();
    if (qty < 10000 && /[a-zA-Z]/.test(rest)) {
      return {
        itemQuery: rest,
        qty,
        unit: null,
        hasInlineModifier: true,
      };
    }
  }

  if (!hasDirectSuggestionMatch) {
    const suffixMulMatch =
      trimmed.match(/^(.+?)\s+[xX*]\s*(\d+(?:[.,]\d+)?)$/) ||
      trimmed.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)[xX]$/);
    if (suffixMulMatch && suffixMulMatch[1].trim()) {
      return {
        itemQuery: suffixMulMatch[1].trim(),
        qty: parseNumericToken(suffixMulMatch[2]),
        unit: null,
        hasInlineModifier: true,
      };
    }

    const suffixUnitMatch = trimmed.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)$/);
    if (suffixUnitMatch) {
      const canonicalUnit = UNIT_ALIASES[suffixUnitMatch[3].toLowerCase()];
      if (canonicalUnit && suffixUnitMatch[1].trim()) {
        return {
          itemQuery: suffixUnitMatch[1].trim(),
          qty: parseNumericToken(suffixUnitMatch[2]),
          unit: canonicalUnit,
          hasInlineModifier: true,
        };
      }
    }

    const suffixNumMatch = trimmed.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)$/);
    if (suffixNumMatch) {
      const qty = parseNumericToken(suffixNumMatch[2]);
      const namePart = suffixNumMatch[1].trim();
      if (qty < 1000 && /[a-zA-Z]/.test(namePart)) {
        return {
          itemQuery: namePart,
          qty,
          unit: null,
          hasInlineModifier: true,
        };
      }
    }
  }

  return { itemQuery: trimmed, qty: 1, unit: null, hasInlineModifier: false };
}

export function buildItemFromSuggestion(
  s: ItemSuggestion,
  qty = 1,
  unitOverride?: string | null
): PurchaseRequestItemFormData {
  const category = s.category || "Bahan Kue";
  const profile = getCategoryFormProfile(category);
  return {
    item_name: s.item_name,
    qty,
    unit: unitOverride || s.satuan_beli || profile.defaultUnit || "Pcs",
    category,
    estimated_price: s.last_unit_price > 0 ? s.last_unit_price : undefined,
    supplier_name: s.last_supplier && s.last_supplier !== "-" ? s.last_supplier : "-",
    notes: "",
  };
}

export function buildQuickItem(
  rawName: string,
  itemSuggestions: ItemSuggestion[],
  qty = 1,
  unitOverride?: string | null
): PurchaseRequestItemFormData {
  const cleanName = rawName.trim();
  const exactMatch = itemSuggestions.find(
    (s) => s.item_name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (exactMatch) {
    return buildItemFromSuggestion(exactMatch, qty, unitOverride);
  }
  return {
    item_name: cleanName,
    qty,
    unit: unitOverride || "Pcs",
    category: "Bahan Kue",
    notes: "",
  };
}

export function filterQuickSuggestions(
  query: string,
  itemSuggestions: ItemSuggestion[]
): ItemSuggestion[] {
  const raw = query.trim();
  if (isSearchTooShort(raw)) return [];
  const q = getEffectiveSearchQuery(raw).toLowerCase();
  if (!q) {
    return [...itemSuggestions]
      .sort((a, b) => (b.tx_count || 0) - (a.tx_count || 0))
      .slice(0, 6);
  }

  return itemSuggestions
    .filter(
      (s) =>
        s.item_name.toLowerCase().includes(q) ||
        (s.aliases && s.aliases.toLowerCase().includes(q))
    )
    .sort((a, b) => {
      const aStarts = a.item_name.toLowerCase().startsWith(q) ? 1 : 0;
      const bStarts = b.item_name.toLowerCase().startsWith(q) ? 1 : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;
      const aMaster = a.is_master ? 1 : 0;
      const bMaster = b.is_master ? 1 : 0;
      if (aMaster !== bMaster) return bMaster - aMaster;
      return (b.tx_count || 0) - (a.tx_count || 0);
    })
    .slice(0, 8);
}
