import React, { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ItemSuggestion,
  PurchaseRequestItemFormData,
  Supplier,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { AdaptiveSelect, SelectOptionItem } from "@/components/ui/searchable-select";
import {
  HighlightText,
  SearchHighlightProvider,
  SearchMinCharHint,
} from "@/components/common/HighlightText";
import { formatRupiah } from "@/lib/formatters";
import {
  COMMON_REQUEST_UNITS,
  buildItemFromSuggestion,
  buildQuickItem,
  filterQuickSuggestions,
  parseInlineQtyAndUnit,
} from "@/components/forms/purchaseRequestQuickAdd";
import {
  Sparkles,
  Plus,
  Minus,
  Trash2,
  RotateCcw,
  X,
  Package,
  Store,
} from "lucide-react";

const BASE_REQUEST_CATEGORIES = [
  "Bahan Kue",
  "Packaging",
  "Buah & Segar",
  "Dairy & Telur",
  "Perlengkapan Toko",
  "Operasional",
];

export interface PurchaseRequestItemsEditorProps {
  items: PurchaseRequestItemFormData[];
  onChange: (items: PurchaseRequestItemFormData[]) => void;
  itemSuggestions?: ItemSuggestion[];
  categories?: string[];
  suppliers?: Supplier[];
  defaultSupplierId?: number | null;
  defaultSupplierName?: string;
  showProcurementFields?: boolean;
  quickQuery: string;
  onQuickQueryChange: (q: string) => void;
  quickInputRef?: React.RefObject<HTMLInputElement | null>;
  emptyStateCopy?: string;
  compactHeaderLabel?: string;
}

export const PurchaseRequestItemsEditor: React.FC<PurchaseRequestItemsEditorProps> = ({
  items,
  onChange,
  itemSuggestions = [],
  categories = [],
  suppliers = [],
  defaultSupplierId = null,
  defaultSupplierName = "",
  showProcurementFields = false,
  quickQuery,
  onQuickQueryChange,
  quickInputRef,
  emptyStateCopy = "Belum ada barang dalam daftar. Ketik nama barang di kotak cepat di atas lalu tekan Enter.",
  compactHeaderLabel = "Daftar Barang",
}) => {
  const internalInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = quickInputRef || internalInputRef;

  const [showSuggestions, setShowSuggestions] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [lastDeleted, setLastDeleted] = useState<{
    index: number;
    item: PurchaseRequestItemFormData;
  } | null>(null);

  const parsedQuick = useMemo(
    () => parseInlineQtyAndUnit(quickQuery, itemSuggestions),
    [quickQuery, itemSuggestions]
  );

  const filteredSuggestions = useMemo(() => {
    const queryForSearch = parsedQuick.itemQuery || quickQuery;
    return filterQuickSuggestions(queryForSearch, itemSuggestions);
  }, [parsedQuick.itemQuery, quickQuery, itemSuggestions]);

  const categoryOptions = useMemo<SelectOptionItem[]>(() => {
    const set = new Set<string>(BASE_REQUEST_CATEGORIES);
    for (const c of categories) {
      if (c && c.trim() && c.trim() !== "-") set.add(c.trim());
    }
    for (const it of items) {
      if (it.category && it.category.trim() && it.category.trim() !== "-") {
        set.add(it.category.trim());
      }
    }
    return Array.from(set).map((c) => ({ value: c, label: c }));
  }, [categories, items]);

  const unitOptions = useMemo<SelectOptionItem[]>(() => {
    const set = new Set<string>(COMMON_REQUEST_UNITS);
    for (const it of items) {
      if (it.unit && it.unit.trim() && it.unit.trim() !== "-") {
        set.add(it.unit.trim());
      }
    }
    return Array.from(set).map((u) => ({ value: u, label: u }));
  }, [items]);

  const supplierOptions = useMemo<SelectOptionItem[]>(() => {
    const opts: SelectOptionItem[] = [
      { value: "__UNASSIGNED__", label: "Belum Ditentukan" },
    ];
    for (const sup of suppliers) {
      opts.push({
        value: String(sup.id),
        label: sup.name,
        sublabel: sup.phone && sup.phone !== "-" ? sup.phone : undefined,
      });
    }
    return opts;
  }, [suppliers]);

  const matchSupplierByName = (rawName?: string): { id: number | null; name: string } => {
    const clean = (rawName || "").trim();
    if (!clean || clean === "-") return { id: null, name: "" };
    const matched = suppliers.find(
      (s) => s.name.trim().toLowerCase() === clean.toLowerCase()
    );
    return matched ? { id: matched.id, name: matched.name } : { id: null, name: clean };
  };

  const applyDefaultProcurementSupplier = (
    draftItem: PurchaseRequestItemFormData
  ): PurchaseRequestItemFormData => {
    if (!showProcurementFields) return draftItem;

    if (defaultSupplierId) {
      const selectedDefault = suppliers.find((s) => s.id === defaultSupplierId);
      if (selectedDefault) {
        return {
          ...draftItem,
          supplier_id: selectedDefault.id,
          supplier_name: selectedDefault.name,
        };
      }
    }
    if (defaultSupplierName && defaultSupplierName !== "-") {
      const resolved = matchSupplierByName(defaultSupplierName);
      return {
        ...draftItem,
        supplier_id: resolved.id,
        supplier_name: resolved.name,
      };
    }

    if (draftItem.supplier_name && draftItem.supplier_name !== "-") {
      const resolved = matchSupplierByName(draftItem.supplier_name);
      return {
        ...draftItem,
        supplier_id: resolved.id,
        supplier_name: resolved.name,
      };
    }
    return draftItem;
  };

  const appendOrMergeItem = (rawItem: PurchaseRequestItemFormData) => {
    const prepared = applyDefaultProcurementSupplier(rawItem);
    const nextList = [...items];
    const existingIdx = nextList.findIndex(
      (it) =>
        it.item_name.trim().toLowerCase() === prepared.item_name.trim().toLowerCase() &&
        it.unit.trim().toLowerCase() === prepared.unit.trim().toLowerCase()
    );

    if (existingIdx >= 0) {
      const prev = nextList[existingIdx];
      nextList[existingIdx] = {
        ...prev,
        qty: Number(((Number(prev.qty) || 0) + (Number(prepared.qty) || 1)).toFixed(2)),
        estimated_price: prev.estimated_price || prepared.estimated_price,
        supplier_id: prev.supplier_id ?? prepared.supplier_id,
        supplier_name:
          prev.supplier_name && prev.supplier_name !== "-"
            ? prev.supplier_name
            : prepared.supplier_name,
      };
      onChange(nextList);
      toast.success(`Qty "${prepared.item_name}" ditambah ke baris yang ada.`);
    } else {
      nextList.push(prepared);
      onChange(nextList);
    }

    setLastDeleted(null);
    onQuickQueryChange("");
    setHighlightedIndex(-1);
    setShowSuggestions(false);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
  };

  const handleSelectSuggestion = (s: ItemSuggestion) => {
    const qty = parsedQuick.hasInlineModifier ? parsedQuick.qty : 1;
    const unitOverride = parsedQuick.unit;
    const built = buildItemFromSuggestion(s, qty, unitOverride);
    appendOrMergeItem(built);
  };

  const handleQuickAddCommit = () => {
    if (highlightedIndex >= 0 && filteredSuggestions[highlightedIndex]) {
      handleSelectSuggestion(filteredSuggestions[highlightedIndex]);
      return;
    }

    const nameToUse = (parsedQuick.itemQuery || quickQuery).trim();
    if (!nameToUse) {
      toast.error("Tulis nama barang terlebih dahulu sebelum menekan Tambah.");
      inputRef.current?.focus();
      return;
    }

    const built = buildQuickItem(
      nameToUse,
      itemSuggestions,
      parsedQuick.qty || 1,
      parsedQuick.unit
    );
    appendOrMergeItem(built);
  };

  const handleQuickKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!showSuggestions) setShowSuggestions(true);
      if (filteredSuggestions.length > 0) {
        setHighlightedIndex((prev) =>
          prev < filteredSuggestions.length - 1 ? prev + 1 : 0
        );
      }
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filteredSuggestions.length > 0) {
        setHighlightedIndex((prev) =>
          prev > 0 ? prev - 1 : filteredSuggestions.length - 1
        );
      }
      return;
    }

    if (e.key === "Escape") {
      if (showSuggestions) {
        e.preventDefault();
        e.stopPropagation();
        setShowSuggestions(false);
        setHighlightedIndex(-1);
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      handleQuickAddCommit();
    }
  };

  const updateRow = (
    idx: number,
    patch: Partial<PurchaseRequestItemFormData>
  ) => {
    const next = [...items];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };

  const removeRow = (idx: number) => {
    const removed = items[idx];
    const next = items.filter((_, i) => i !== idx);
    onChange(next);
    if (removed) {
      setLastDeleted({ index: idx, item: removed });
    }
  };

  const undoRemove = () => {
    if (!lastDeleted) return;
    const next = [...items];
    const insertAt = Math.min(lastDeleted.index, next.length);
    next.splice(insertAt, 0, lastDeleted.item);
    onChange(next);
    setLastDeleted(null);
  };

  const stepQty = (idx: number, delta: number) => {
    const current = Number(items[idx]?.qty) || 1;
    const nextQty = Math.max(0.5, Number((current + delta).toFixed(2)));
    updateRow(idx, { qty: nextQty });
  };

  return (
    <div className="space-y-3">
      {/* Quick-Add Search & Smart Parser Bar */}
      <div className="space-y-1.5 relative">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
            Tambah Cepat Barang
          </span>
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400 hidden sm:inline">
            Contoh: "3 kg gula pasir" atau "tepung x5"
          </span>
        </div>

        <InputGroup className="h-11 sm:h-10 rounded-xl border-amber-300 dark:border-amber-800/70 bg-white dark:bg-zinc-950 shadow-xs focus-within:ring-2 focus-within:ring-amber-600/30">
          <InputGroupAddon align="inline-start" className="pl-3 pr-1">
            <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            ref={inputRef}
            type="text"
            value={quickQuery}
            onChange={(e) => {
              onQuickQueryChange(e.target.value);
              setShowSuggestions(true);
              setHighlightedIndex(-1);
            }}
            onFocus={() => setShowSuggestions(true)}
            onBlur={() => {
              setTimeout(() => setShowSuggestions(false), 180);
            }}
            onKeyDown={handleQuickKeyDown}
            placeholder='Ketik nama bahan atau "3 kg gula pasir", lalu Enter...'
            className="text-xs font-medium text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400"
            aria-label="Tambah cepat barang belanja"
          />
          <InputGroupAddon align="inline-end" className="pr-1.5 gap-1">
            {quickQuery && (
              <InputGroupButton
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Bersihkan ketikan barang"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onQuickQueryChange("");
                  setHighlightedIndex(-1);
                  inputRef.current?.focus();
                }}
                className="text-zinc-500 hover:text-zinc-800"
              >
                <X className="w-3.5 h-3.5" />
              </InputGroupButton>
            )}
            <Button
              type="button"
              size="sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleQuickAddCommit}
              disabled={!quickQuery.trim() && highlightedIndex < 0}
              className="h-8 px-3 text-xs font-semibold rounded-lg bg-amber-700 hover:bg-amber-800 text-white disabled:opacity-45"
            >
              <Plus className="w-3.5 h-3.5 mr-1" /> Tambah
            </Button>
          </InputGroupAddon>
        </InputGroup>

        {parsedQuick.hasInlineModifier && parsedQuick.itemQuery && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-amber-900 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 px-2.5 py-1 rounded-lg">
            <span>Terdeteksi otomatis:</span>
            <Badge
              variant="outline"
              className="text-[10px] border-amber-400 text-amber-900 dark:text-amber-200 bg-white dark:bg-zinc-900"
            >
              {parsedQuick.qty} {parsedQuick.unit || "Pcs"}
            </Badge>
            <strong className="font-semibold">{parsedQuick.itemQuery}</strong>
          </div>
        )}

        <SearchMinCharHint query={parsedQuick.itemQuery || quickQuery} />

        {/* Autocomplete Dropdown */}
        {showSuggestions && filteredSuggestions.length > 0 && (
          <div
            role="listbox"
            aria-label="Saran bahan & barang"
            className="absolute left-0 right-0 top-full mt-1 z-40 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-xl max-h-60 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800"
          >
            <SearchHighlightProvider query={parsedQuick.itemQuery || quickQuery}>
              {filteredSuggestions.map((s, idx) => {
                const isActive = idx === highlightedIndex;
                return (
                  <button
                    key={`${s.item_name}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectSuggestion(s);
                    }}
                    className={`w-full text-left px-3 py-2.5 min-h-[44px] flex items-center justify-between gap-3 transition-colors ${
                      isActive
                        ? "bg-amber-50 dark:bg-amber-950/40"
                        : "hover:bg-zinc-50 dark:hover:bg-zinc-900"
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          <HighlightText text={s.item_name} />
                        </span>
                        {s.is_master && (
                          <Badge className="bg-emerald-700 text-white text-[10px] px-1.5 py-0">
                            Master
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>{s.category || "Bahan Kue"}</span>
                        {s.satuan_beli && <span>Satuan: {s.satuan_beli}</span>}
                        {s.last_supplier && s.last_supplier !== "-" && (
                          <span className="truncate max-w-[160px]">
                            Toko: {s.last_supplier}
                          </span>
                        )}
                        {s.last_unit_price > 0 && (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {formatRupiah(s.last_unit_price)}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 shrink-0 inline-flex items-center gap-1">
                      <Plus className="w-3.5 h-3.5" /> Pilih
                    </span>
                  </button>
                );
              })}
            </SearchHighlightProvider>
          </div>
        )}
      </div>

      {/* Undo Deleted Item Banner */}
      {lastDeleted && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs">
          <span className="text-zinc-700 dark:text-zinc-300 truncate">
            Dihapus: <strong>{lastDeleted.item.item_name}</strong> ({lastDeleted.item.qty}{" "}
            {lastDeleted.item.unit})
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={undoRemove}
            className="h-8 px-2.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100/70 shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1" /> Urungkan
          </Button>
        </div>
      )}

      {/* Daftar Barang Header */}
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5">
          <Package className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          {compactHeaderLabel} ({items.length})
        </span>
        {items.length > 0 && (
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
            Total qty: {items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0)} item
          </span>
        )}
      </div>

      {/* Empty State vs Item Rows */}
      {items.length === 0 ? (
        <div className="p-5 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-900/40 text-center text-xs text-zinc-600 dark:text-zinc-400">
          {emptyStateCopy}
        </div>
      ) : (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 divide-y divide-zinc-200/80 dark:divide-zinc-800">
          {items.map((item, idx) => {
            const qtyVal = Number(item.qty) || 1;
            const estSubtotal =
              item.estimated_price && item.estimated_price > 0
                ? item.estimated_price * qtyVal
                : 0;

            return (
              <div key={`${idx}-${item.id || "new"}`} className="p-3 space-y-2.5">
                {/* Row Header: Number + Name + Remove */}
                <div className="flex items-center gap-2">
                  <span className="w-6 h-6 rounded-md bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300 text-[11px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                    {idx + 1}
                  </span>
                  <Input
                    value={item.item_name}
                    onChange={(e) => updateRow(idx, { item_name: e.target.value })}
                    placeholder="Nama barang..."
                    aria-label={`Nama barang baris ${idx + 1}`}
                    className="h-10 sm:h-9 text-xs font-semibold flex-1 bg-zinc-50/60 dark:bg-zinc-900"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeRow(idx)}
                    aria-label={`Hapus baris ${idx + 1}`}
                    className="h-10 w-10 sm:h-9 sm:w-9 text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 shrink-0 rounded-lg"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>

                {/* Row Controls Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  {/* Qty Stepper */}
                  <div className="sm:col-span-3 space-y-1">
                    <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                      Jumlah
                    </label>
                    <InputGroup className="h-10 sm:h-9 rounded-lg border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                      <InputGroupAddon align="inline-start" className="pl-1">
                        <InputGroupButton
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          onClick={() => stepQty(idx, -1)}
                          aria-label={`Kurangi jumlah ${item.item_name || idx + 1}`}
                          className="h-8 w-8 sm:h-7 sm:w-7 text-zinc-700 dark:text-zinc-300"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </InputGroupButton>
                      </InputGroupAddon>
                      <InputGroupInput
                        type="number"
                        step="any"
                        min="0.01"
                        value={item.qty}
                        onChange={(e) => {
                          const parsed = parseFloat(e.target.value);
                          updateRow(idx, {
                            qty: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
                          });
                        }}
                        aria-label={`Jumlah barang baris ${idx + 1}`}
                        className="text-center text-xs font-bold tabular-nums px-1"
                      />
                      <InputGroupAddon align="inline-end" className="pr-1">
                        <InputGroupButton
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          onClick={() => stepQty(idx, 1)}
                          aria-label={`Tambah jumlah ${item.item_name || idx + 1}`}
                          className="h-8 w-8 sm:h-7 sm:w-7 text-zinc-700 dark:text-zinc-300"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                  </div>

                  {/* Satuan (Creatable AdaptiveSelect) */}
                  <div className="sm:col-span-3 space-y-1">
                    <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                      Satuan
                    </label>
                    <AdaptiveSelect
                      value={item.unit || "Pcs"}
                      onValueChange={(val) => updateRow(idx, { unit: val || "Pcs" })}
                      options={unitOptions}
                      placeholder="Pilih satuan"
                      searchPlaceholder="Cari / ketik satuan..."
                      creatable={true}
                      creatablePrefix="Satuan"
                      className="h-10 sm:h-9 text-xs"
                    />
                  </div>

                  {/* Kategori (AdaptiveSelect) */}
                  <div
                    className={`${
                      showProcurementFields ? "sm:col-span-3" : "sm:col-span-3"
                    } space-y-1`}
                  >
                    <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                      Kategori
                    </label>
                    <AdaptiveSelect
                      value={item.category || "Bahan Kue"}
                      onValueChange={(val) =>
                        updateRow(idx, { category: val || "Bahan Kue" })
                      }
                      options={categoryOptions}
                      placeholder="Pilih kategori"
                      searchPlaceholder="Cari kategori..."
                      creatable={true}
                      creatablePrefix="Kategori"
                      className="h-10 sm:h-9 text-xs"
                    />
                  </div>

                  {/* Estimasi Harga / Catatan when compact */}
                  {showProcurementFields ? (
                    <div className="sm:col-span-3 space-y-1">
                      <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                        Est. Harga / Satuan
                      </label>
                      <Input
                        type="number"
                        step="any"
                        min="0"
                        value={item.estimated_price ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value;
                          updateRow(idx, {
                            estimated_price:
                              raw === "" ? undefined : Math.max(0, Number(raw) || 0),
                          });
                        }}
                        placeholder="Opsional Rp"
                        className="h-10 sm:h-9 text-xs tabular-nums"
                      />
                    </div>
                  ) : (
                    <div className="sm:col-span-3 space-y-1">
                      <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                        Catatan Item
                      </label>
                      <Input
                        value={item.notes || ""}
                        onChange={(e) => updateRow(idx, { notes: e.target.value })}
                        placeholder="Merk / varian..."
                        className="h-10 sm:h-9 text-xs"
                      />
                    </div>
                  )}

                  {/* Extra row for Supplier & Notes when in Purchasing mode */}
                  {showProcurementFields && (
                    <>
                      <div className="sm:col-span-6 space-y-1">
                        <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 flex items-center gap-1">
                          <Store className="w-3 h-3 text-zinc-500" aria-hidden="true" />
                          Supplier Item
                        </label>
                        <AdaptiveSelect
                          value={
                            item.supplier_id
                              ? String(item.supplier_id)
                              : "__UNASSIGNED__"
                          }
                          onValueChange={(val) => {
                            if (!val || val === "__UNASSIGNED__") {
                              updateRow(idx, {
                                supplier_id: null,
                                supplier_name: "",
                              });
                              return;
                            }
                            const matched = suppliers.find(
                              (s) => String(s.id) === val
                            );
                            updateRow(idx, {
                              supplier_id: matched ? matched.id : Number(val) || null,
                              supplier_name: matched ? matched.name : "",
                            });
                          }}
                          options={supplierOptions}
                          placeholder="Belum Ditentukan"
                          searchPlaceholder="Cari supplier..."
                          className="h-10 sm:h-9 text-xs"
                        />
                      </div>
                      <div className="sm:col-span-6 space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                            Catatan Barang Susulan
                          </label>
                          {estSubtotal > 0 && (
                            <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              Subtotal: {formatRupiah(estSubtotal)}
                            </span>
                          )}
                        </div>
                        <Input
                          value={item.notes || ""}
                          onChange={(e) => updateRow(idx, { notes: e.target.value })}
                          placeholder="Catatan merk / alasan susulan (opsional)..."
                          className="h-10 sm:h-9 text-xs"
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
