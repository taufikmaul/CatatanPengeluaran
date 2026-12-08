import type { ProductionCatalogItem, ProductionStreamType } from "@/types";

export const STREAM_OPTIONS: Array<{
  id: ProductionStreamType;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    id: "cake_ready",
    label: "Cake Ready",
    shortLabel: "Cake Ready",
    description: "Kue jadi reguler (otomatis kurangi Cake Stock)",
  },
  {
    id: "custom",
    label: "Custom Cake",
    shortLabel: "Custom",
    description: "Pesanan custom (wajib pilih rasa dan ukuran loyang)",
  },
  {
    id: "cake_stock",
    label: "Cake Stock (Base)",
    shortLabel: "Cake Stock",
    description: "Stok sponge cake setengah jadi per rasa & ukuran",
  },
  {
    id: "batch_pastry",
    label: "Dessert Box, Brownies & Cookies",
    shortLabel: "Pastry & Box",
    description: "Produksi batch kecil, slice, brownies, dan cookies",
  },
];

export const REJECT_REASONS = [
  "Gosong",
  "Bantat / Kempes",
  "Retak / Patah",
  "Rusak Dekorasi",
  "Adonan Kurang",
  "Terjatuh / Kontaminasi",
  "Lainnya",
];

export const CAKE_BASE_FLAVORS = ["Coklat", "Vanilla", "Red Velvet", "Mocca"];

export function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatQty(val: number | null | undefined): string {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return "0";
  return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(/\.0$/, "");
}

export function classifyCatalogStream(item: ProductionCatalogItem): ProductionStreamType {
  if (item.item_type === "prepared") {
    return "cake_stock";
  }
  const catLow = (item.category || "").toLowerCase();
  if (catLow.includes("custom")) {
    return "custom";
  }
  if (catLow.includes("cake ready") || (catLow.includes("cake") && !catLow.includes("cup"))) {
    return "cake_ready";
  }
  return "batch_pastry";
}

export function getStreamLabel(stream: ProductionStreamType | string): string {
  const found = STREAM_OPTIONS.find((s) => s.id === stream);
  return found ? found.label : String(stream);
}

export function extractBaseFlavorFromItem(item: ProductionCatalogItem): string {
  if (item.base_flavor) return item.base_flavor;
  const low = `${item.name} ${item.product_group || ""}`.toLowerCase();
  if (low.includes("red velvet")) return "Red Velvet";
  if (low.includes("mocca")) return "Mocca";
  if (low.includes("vanilla")) return "Vanilla";
  return "Coklat";
}
