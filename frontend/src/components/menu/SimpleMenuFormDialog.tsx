import React, { useEffect, useMemo, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { AdaptiveSelect } from "@/components/ui/searchable-select";
import {
  RecipeQuickAddAutocomplete,
  type QuickAddSelection,
} from "./RecipeQuickAddAutocomplete";
import { getMenuConversionHint } from "@/lib/api";
import { formatRupiah } from "@/lib/formatters";
import { cn } from "@/lib/utils";
import type {
  IngredientCostGroup,
  MasterItem,
  MenuIngredientInput,
  MenuItemType,
  MenuProduct,
  MenuProductPayload,
} from "@/types";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

interface SimpleIngredientRow {
  key: string;
  cost_group: IngredientCostGroup;
  master_item_id: number | null;
  sub_menu_id: number | null;
  include_sub_packaging: boolean;
  ingredient_name: string;
  qty: string;
  unit: string;
  yield_factor: string;
  conversion_hint?: string;
  // Data lanjutan dipertahankan saat simpan dari mode simple
  waste_pct: number;
  unit_cost_override: number | null;
  notes: string | null;
}

interface SimpleMenuFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingMenu: MenuProduct | null;
  masterItems: MasterItem[];
  allMenus: MenuProduct[];
  defaultItemType?: MenuItemType;
  units: string[];
  existingCategories: string[];
  isSubmitting: boolean;
  onSubmit: (payload: MenuProductPayload) => void;
  onSwitchToFull: () => void;
}

export const SimpleMenuFormDialog: React.FC<SimpleMenuFormDialogProps> = ({
  open,
  onOpenChange,
  editingMenu,
  masterItems,
  allMenus,
  defaultItemType = "finished",
  units,
  existingCategories,
  isSubmitting,
  onSubmit,
  onSwitchToFull,
}) => {
  const [itemType, setItemType] = useState<MenuItemType>(defaultItemType);
  const [name, setName] = useState("");
  const [category, setCategory] = useState(existingCategories[0] || "Lainnya");
  const [unit, setUnit] = useState("Porsi");
  const [sellingPrice, setSellingPrice] = useState("");
  const [batchYieldQty, setBatchYieldQty] = useState("1");
  const [batchYieldUnit, setBatchYieldUnit] = useState("Gram");
  const [ingredients, setIngredients] = useState<SimpleIngredientRow[]>([]);
  const [lastAddedNotice, setLastAddedNotice] = useState<{
    label: string;
    group: IngredientCostGroup;
  } | null>(null);
  const [initialSnapshot, setInitialSnapshot] = useState<string | null>(null);

  const unitOptions = useMemo(
    () =>
      Array.from(
        new Set(["Gram", "ml", "Pcs", "Butir", "Lembar", "Porsi", "Box", "Loyang", ...units])
      ),
    [units]
  );

  const masterMap = useMemo(() => {
    const map = new Map<number, MasterItem>();
    for (const m of masterItems) map.set(m.id, m);
    return map;
  }, [masterItems]);

  const subMenuMap = useMemo(() => {
    const map = new Map<number, MenuProduct>();
    for (const m of allMenus) map.set(m.id, m);
    return map;
  }, [allMenus]);

  useEffect(() => {
    if (!open) {
      setInitialSnapshot(null);
      setLastAddedNotice(null);
      return;
    }

    if (editingMenu) {
      const nextType = editingMenu.item_type || "finished";
      const nextName = editingMenu.name || "";
      const nextCat = editingMenu.category || existingCategories[0] || "Lainnya";
      const nextUnit = editingMenu.unit || "Porsi";
      const nextSell =
        editingMenu.selling_price && editingMenu.selling_price > 0
          ? String(editingMenu.selling_price)
          : "";
      const nextYieldQty =
        editingMenu.batch_yield_qty && editingMenu.batch_yield_qty > 0
          ? String(editingMenu.batch_yield_qty)
          : "1";
      const nextYieldUnit = editingMenu.batch_yield_unit || nextUnit || "Gram";
      const nextRows: SimpleIngredientRow[] = (editingMenu.ingredients || []).map(
        (ing, idx) => ({
          key: `ing-${ing.id || idx}-${idx}`,
          cost_group: ing.cost_group || "ingredient",
          master_item_id: ing.master_item_id ?? null,
          sub_menu_id: ing.sub_menu_id ?? null,
          include_sub_packaging: Boolean(ing.include_sub_packaging),
          ingredient_name: ing.ingredient_name || "",
          qty: String(ing.qty ?? 1),
          unit: ing.unit || "Gram",
          yield_factor: String(ing.yield_factor || 1),
          waste_pct: Number(ing.waste_pct || 0),
          unit_cost_override:
            ing.unit_cost_override !== undefined && ing.unit_cost_override !== null
              ? Number(ing.unit_cost_override)
              : null,
          notes: ing.notes ?? null,
        })
      );

      setItemType(nextType);
      setName(nextName);
      setCategory(nextCat);
      setUnit(nextUnit);
      setSellingPrice(nextSell);
      setBatchYieldQty(nextYieldQty);
      setBatchYieldUnit(nextYieldUnit);
      setIngredients(nextRows);
      setInitialSnapshot(
        JSON.stringify({
          itemType: nextType,
          name: nextName,
          category: nextCat,
          unit: nextUnit,
          sellingPrice: nextSell,
          batchYieldQty: nextYieldQty,
          batchYieldUnit: nextYieldUnit,
          ingredients: nextRows.map((r) => ({
            master_item_id: r.master_item_id,
            sub_menu_id: r.sub_menu_id,
            ingredient_name: r.ingredient_name,
            qty: r.qty,
            unit: r.unit,
          })),
        })
      );
    } else {
      const defCat = existingCategories[0] || "Lainnya";
      const defUnit = defaultItemType === "prepared" ? "Gram" : "Porsi";
      setItemType(defaultItemType);
      setName("");
      setCategory(defCat);
      setUnit(defUnit);
      setSellingPrice("");
      setBatchYieldQty("1");
      setBatchYieldUnit(defUnit);
      setIngredients([]);
      setInitialSnapshot(
        JSON.stringify({
          itemType: defaultItemType,
          name: "",
          category: defCat,
          unit: defUnit,
          sellingPrice: "",
          batchYieldQty: "1",
          batchYieldUnit: defUnit,
          ingredients: [],
        })
      );
    }
  }, [open, editingMenu, defaultItemType, existingCategories]);

  const currentSnapshot = JSON.stringify({
    itemType,
    name,
    category,
    unit,
    sellingPrice,
    batchYieldQty,
    batchYieldUnit,
    ingredients: ingredients.map((r) => ({
      master_item_id: r.master_item_id,
      sub_menu_id: r.sub_menu_id,
      ingredient_name: r.ingredient_name,
      qty: r.qty,
      unit: r.unit,
    })),
  });

  const closeGuard = useDirtyCloseConfirm(
    Boolean(open && initialSnapshot !== null && currentSnapshot !== initialSnapshot),
    () => onOpenChange(false)
  );

  const existingMasterCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const r of ingredients) {
      if (r.master_item_id !== null) {
        map.set(r.master_item_id, (map.get(r.master_item_id) || 0) + 1);
      }
    }
    return map;
  }, [ingredients]);

  const existingSubMenuCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const r of ingredients) {
      if (r.sub_menu_id !== null) {
        map.set(r.sub_menu_id, (map.get(r.sub_menu_id) || 0) + 1);
      }
    }
    return map;
  }, [ingredients]);

  const applyConversionHint = async (
    rowKey: string,
    source: { masterId?: number | null; subMenuId?: number | null },
    recipeUnit: string
  ) => {
    if (!source.masterId && !source.subMenuId) return;
    try {
      const res = await getMenuConversionHint({
        masterItemId: source.masterId,
        subMenuId: source.subMenuId,
        recipeUnit,
      });
      setIngredients((prev) =>
        prev.map((r) =>
          r.key === rowKey
            ? {
                ...r,
                yield_factor: String(res.yield_factor),
                conversion_hint: res.reason,
              }
            : r
        )
      );
    } catch {
      // Abaikan bila offline; nilai default tetap bisa diedit atau disimpan
    }
  };

  const handleQuickAdd = (selection: QuickAddSelection) => {
    const key = `ing-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (selection.kind === "master") {
      const mi = selection.item;
      const preferredUnit =
        selection.targetGroup === "packaging"
          ? mi.satuan_beli || "Pcs"
          : mi.satuan_resep || mi.satuan_beli || "Gram";
      const row: SimpleIngredientRow = {
        key,
        cost_group: selection.targetGroup,
        master_item_id: mi.id,
        sub_menu_id: null,
        include_sub_packaging: false,
        ingredient_name: mi.item_name,
        qty: "1",
        unit: preferredUnit,
        yield_factor: "1",
        waste_pct: 0,
        unit_cost_override: null,
        notes: null,
      };
      setIngredients((prev) => [...prev, row]);
      setLastAddedNotice({ label: mi.item_name, group: selection.targetGroup });
      void applyConversionHint(key, { masterId: mi.id }, preferredUnit);
      return;
    }

    if (selection.kind === "submenu") {
      const sub = selection.menu;
      const preferredUnit = sub.batch_yield_unit || sub.unit || "Gram";
      const row: SimpleIngredientRow = {
        key,
        cost_group: selection.targetGroup,
        master_item_id: null,
        sub_menu_id: sub.id,
        include_sub_packaging: false,
        ingredient_name: sub.name,
        qty: "1",
        unit: preferredUnit,
        yield_factor: "1",
        waste_pct: 0,
        unit_cost_override: null,
        notes: null,
      };
      setIngredients((prev) => [...prev, row]);
      setLastAddedNotice({ label: sub.name, group: selection.targetGroup });
      void applyConversionHint(key, { subMenuId: sub.id }, preferredUnit);
      return;
    }

    const row: SimpleIngredientRow = {
      key,
      cost_group: selection.targetGroup,
      master_item_id: null,
      sub_menu_id: null,
      include_sub_packaging: false,
      ingredient_name: selection.name,
      qty: "1",
      unit: selection.targetGroup === "packaging" ? "Pcs" : "Gram",
      yield_factor: "1",
      waste_pct: 0,
      unit_cost_override: null,
      notes: null,
    };
    setIngredients((prev) => [...prev, row]);
    setLastAddedNotice({ label: selection.name, group: selection.targetGroup });
  };

  const handleUpdateRow = (key: string, patch: Partial<SimpleIngredientRow>) => {
    setIngredients((prev) =>
      prev.map((r) => (r.key === key ? { ...r, ...patch } : r))
    );
  };

  const handleRemoveRow = (key: string) => {
    setIngredients((prev) => prev.filter((r) => r.key !== key));
  };

  const isSellable =
    itemType === "prepared" ? Boolean(editingMenu?.is_sellable) : true;
  const sellingPriceNum = isSellable
    ? Math.max(0, Number(sellingPrice) || 0)
    : 0;
  const yieldNum =
    itemType === "prepared"
      ? Math.max(0.0001, Number(batchYieldQty) || 1)
      : Math.max(0.0001, Number(editingMenu?.batch_yield_qty) || 1);

  const costSummary = useMemo(() => {
    let rawIngredients = 0;
    let packaging = 0;
    let usesEstimate = false;
    const lineCosts = new Map<string, { cost: number; estimated: boolean }>();

    for (const row of ingredients) {
      const qtyNum = Math.max(0, Number(row.qty) || 0);
      const yf = Math.max(0.0001, Number(row.yield_factor) || 1);
      const effQty =
        row.waste_pct > 0 ? qtyNum / (1 - Math.min(99, row.waste_pct) / 100) : qtyNum;

      let sourceUnitPrice = 0;
      let isEstimated = false;
      if (row.sub_menu_id !== null) {
        const sub = subMenuMap.get(row.sub_menu_id);
        if (sub) {
          sourceUnitPrice = row.include_sub_packaging
            ? Number(sub.effective_hpp || 0)
            : Number(sub.core_unit_hpp ?? sub.effective_hpp ?? 0);
        }
      } else if (row.master_item_id !== null) {
        const mi = masterMap.get(row.master_item_id);
        if (mi) {
          if (mi.last_unit_price > 0) {
            sourceUnitPrice = mi.last_unit_price;
          } else if (mi.estimated_price && mi.estimated_price > 0) {
            sourceUnitPrice = mi.estimated_price;
            isEstimated = true;
          }
        }
      }

      const unitCost =
        row.unit_cost_override !== null ? row.unit_cost_override : sourceUnitPrice;
      const cost = (effQty / yf) * unitCost;
      if (isEstimated && row.unit_cost_override === null && cost > 0) {
        usesEstimate = true;
      }
      lineCosts.set(row.key, {
        cost,
        estimated: isEstimated && row.unit_cost_override === null,
      });

      if (row.cost_group === "packaging") {
        packaging += cost;
      } else {
        rawIngredients += cost;
      }
    }

    const totalBatchExtra =
      Number(editingMenu?.labor_cost || 0) + Number(editingMenu?.other_fee || 0);
    const unitHpp =
      ingredients.length > 0
        ? (rawIngredients + totalBatchExtra) / yieldNum + packaging
        : Number(editingMenu?.hpp_manual || 0);

    const grossMargin = isSellable && sellingPriceNum > 0 ? sellingPriceNum - unitHpp : 0;
    const foodCostPct =
      isSellable && sellingPriceNum > 0 && unitHpp > 0
        ? (unitHpp / sellingPriceNum) * 100
        : 0;

    return { lineCosts, unitHpp, grossMargin, foodCostPct, usesEstimate };
  }, [ingredients, masterMap, subMenuMap, editingMenu, yieldNum, isSellable, sellingPriceNum]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      toast.error("Nama menu atau resep wajib diisi.");
      return;
    }

    const parsedIngredients: MenuIngredientInput[] = [];
    for (const row of ingredients) {
      const qtyVal = Number(row.qty);
      if (!Number.isFinite(qtyVal) || qtyVal <= 0) {
        toast.error(`Takaran untuk "${row.ingredient_name || "bahan"}" harus lebih dari 0.`);
        return;
      }
      const yfVal = Number(row.yield_factor) || 1;
      parsedIngredients.push({
        master_item_id: row.master_item_id,
        sub_menu_id: row.sub_menu_id,
        cost_group: row.cost_group,
        include_sub_packaging: row.include_sub_packaging,
        waste_pct: row.waste_pct,
        ingredient_name: row.ingredient_name.trim(),
        qty: qtyVal,
        unit: row.unit.trim() || (row.cost_group === "packaging" ? "Pcs" : "Gram"),
        unit_cost_override: row.unit_cost_override,
        yield_factor: yfVal > 0 ? yfVal : 1,
        notes: row.notes,
      });
    }

    const payload: MenuProductPayload = {
      name: cleanName,
      anonymous_name: editingMenu?.anonymous_name ?? null,
      sku: editingMenu?.sku ?? null,
      category: category.trim() || "Lainnya",
      product_group: editingMenu?.product_group ?? null,
      base_flavor: editingMenu?.base_flavor ?? null,
      cake_size: editingMenu?.cake_size ?? null,
      unit: unit.trim() || "Porsi",
      item_type: itemType,
      is_sellable: isSellable,
      batch_yield_qty: itemType === "prepared" ? yieldNum : Number(editingMenu?.batch_yield_qty || 1),
      batch_yield_unit:
        itemType === "prepared"
          ? batchYieldUnit.trim() || unit.trim() || "Gram"
          : editingMenu?.batch_yield_unit || unit.trim() || "Porsi",
      waste_loss_pct: Number(editingMenu?.waste_loss_pct || 0),
      labor_cost: Number(editingMenu?.labor_cost || 0),
      target_food_cost_pct: editingMenu?.target_food_cost_pct ?? null,
      shelf_life_days: editingMenu?.shelf_life_days ?? null,
      storage_method: editingMenu?.storage_method ?? null,
      selling_price: sellingPriceNum,
      hpp_manual: Number(editingMenu?.hpp_manual || 0),
      hpp_mode:
        parsedIngredients.length > 0
          ? editingMenu?.hpp_mode === "manual"
            ? "manual"
            : "auto"
          : editingMenu?.hpp_mode || "auto",
      other_fee: Number(editingMenu?.other_fee || 0),
      other_fee_description: editingMenu?.other_fee_description ?? null,
      batch_cost_items: editingMenu?.batch_cost_items?.map((b) => ({
        category: b.category,
        name: b.name,
        amount: b.amount,
      })),
      notes: editingMenu?.notes ?? null,
      is_active: editingMenu ? editingMenu.is_active : true,
      ingredients: parsedIngredients,
    };

    onSubmit(payload);
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) closeGuard.requestClose();
        }}
      >
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto rounded-xl p-5 sm:p-6">
          <DialogHeader className="pb-3 border-b border-border/80">
            <DialogTitle className="text-base font-bold tracking-tight text-foreground">
              {editingMenu ? "Edit Resep (Simple)" : "Tambah Resep (Simple)"}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Isi info utama dan daftar bahan untuk menghitung estimasi HPP otomatis.
            </DialogDescription>
          </DialogHeader>

          <form noValidate onSubmit={handleSubmit} className="space-y-4 pt-2">
            {/* Jenis Resep */}
            <div className="space-y-1">
              <span className="text-xs font-medium text-foreground block">Jenis</span>
              <div
                role="group"
                aria-label="Jenis resep"
                className="grid grid-cols-3 gap-1.5 rounded-lg border border-border/80 bg-muted/40 p-1"
              >
                {(
                  [
                    { value: "finished", label: "Menu Jual" },
                    { value: "prepared", label: "Prepared" },
                    { value: "bundle", label: "Bundling" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={itemType === opt.value}
                    onClick={() => setItemType(opt.value)}
                    className={cn(
                      "min-h-[36px] sm:min-h-[30px] rounded-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      itemType === opt.value
                        ? "bg-background text-foreground shadow-2xs border border-border/70"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Nama */}
            <div className="space-y-1">
              <label
                htmlFor="simple-menu-name"
                className="text-xs font-medium text-foreground block"
              >
                Nama {itemType === "prepared" ? "Prepared" : "Menu / Resep"}{" "}
                <span className="text-rose-500">*</span>
              </label>
              <Input
                id="simple-menu-name"
                placeholder={
                  itemType === "prepared"
                    ? "Contoh: Ganache Coklat"
                    : "Contoh: Matcha Latte"
                }
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-9 text-xs"
                autoFocus
                required
              />
            </div>

            {/* Kategori, Satuan, Harga / Yield */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Kategori
                </label>
                <AdaptiveSelect
                  value={category}
                  onValueChange={setCategory}
                  options={
                    existingCategories.length > 0 ? existingCategories : ["Lainnya"]
                  }
                  creatable={true}
                  creatablePrefix="Kategori"
                  placeholder="Pilih kategori..."
                />
              </div>

              {itemType === "prepared" ? (
                <>
                  <div className="space-y-1">
                    <label
                      htmlFor="simple-menu-yield-qty"
                      className="text-xs font-medium text-foreground block"
                    >
                      Hasil per Batch
                    </label>
                    <Input
                      id="simple-menu-yield-qty"
                      type="number"
                      inputMode="decimal"
                      min={0.0001}
                      step="any"
                      placeholder="1000"
                      value={batchYieldQty}
                      onChange={(e) => setBatchYieldQty(e.target.value)}
                      className="h-9 text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground block">
                      Satuan Hasil
                    </label>
                    <AdaptiveSelect
                      value={batchYieldUnit}
                      onValueChange={(val) => {
                        setBatchYieldUnit(val);
                        setUnit(val);
                      }}
                      options={unitOptions}
                      creatable={true}
                      creatablePrefix="Satuan"
                      placeholder="Gram / ml..."
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground block">
                      Satuan Jual
                    </label>
                    <AdaptiveSelect
                      value={unit}
                      onValueChange={setUnit}
                      options={unitOptions}
                      creatable={true}
                      creatablePrefix="Satuan"
                      placeholder="Porsi / Cup..."
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="simple-menu-price"
                      className="text-xs font-medium text-foreground block"
                    >
                      Harga Jual
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">
                        Rp
                      </span>
                      <Input
                        id="simple-menu-price"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        placeholder="35000"
                        value={sellingPrice}
                        onChange={(e) => setSellingPrice(e.target.value)}
                        className="h-9 pl-8 text-xs tabular-nums"
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Daftar Bahan & Quick Add */}
            <div className="pt-3 border-t border-border/70 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  Daftar Bahan ({ingredients.length})
                </span>
                {costSummary.usesEstimate && (
                  <span className="text-[11px] text-muted-foreground">
                    ~ memakai harga perkiraan
                  </span>
                )}
              </div>

              <RecipeQuickAddAutocomplete
                masterItems={masterItems}
                menuOptions={allMenus}
                parentItemType={itemType}
                excludeMenuId={editingMenu?.id}
                existingMasterCounts={existingMasterCounts}
                existingSubMenuCounts={existingSubMenuCounts}
                onAddItem={handleQuickAdd}
                lastAddedNotice={lastAddedNotice}
              />

              {ingredients.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
                  Belum ada bahan. Ketik nama item di kotak pencarian di atas untuk menambahkan.
                </div>
              ) : (
                <div className="divide-y divide-border/70 rounded-lg border border-border/80 bg-background">
                  {ingredients.map((row) => {
                    const line = costSummary.lineCosts.get(row.key);
                    return (
                      <div key={row.key} className="p-2.5 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-foreground flex-1 min-w-0 truncate">
                            {row.ingredient_name}
                          </span>
                          {row.cost_group === "packaging" && (
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 shrink-0">
                              Kemasan
                            </Badge>
                          )}
                          <span className="text-xs font-semibold tabular-nums text-foreground shrink-0">
                            {line && line.cost > 0
                              ? `${line.estimated ? "~" : ""}${formatRupiah(line.cost)}`
                              : "-"}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveRow(row.key)}
                            aria-label={`Hapus ${row.ingredient_name}`}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-rose-600 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-center">
                          <div className="sm:col-span-4">
                            <Input
                              type="number"
                              inputMode="decimal"
                              min={0.0001}
                              step="any"
                              aria-label={`Jumlah ${row.ingredient_name}`}
                              placeholder="Qty"
                              value={row.qty}
                              onChange={(e) =>
                                handleUpdateRow(row.key, { qty: e.target.value })
                              }
                              className="h-8 text-xs tabular-nums"
                            />
                          </div>
                          <div className="sm:col-span-4">
                            <AdaptiveSelect
                              value={row.unit}
                              onValueChange={(nextUnit) => {
                                handleUpdateRow(row.key, { unit: nextUnit });
                                void applyConversionHint(
                                  row.key,
                                  {
                                    masterId: row.master_item_id,
                                    subMenuId: row.sub_menu_id,
                                  },
                                  nextUnit
                                );
                              }}
                              options={unitOptions}
                              creatable={true}
                              creatablePrefix="Satuan"
                              placeholder="Satuan..."
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="col-span-2 sm:col-span-4 text-[11px] text-muted-foreground truncate">
                            {row.conversion_hint || ""}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Ringkasan HPP & Margin */}
            <div className="rounded-lg border border-border/80 bg-muted/25 p-3 grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <span className="text-[11px] text-muted-foreground block">
                  Estimasi HPP / {itemType === "prepared" ? batchYieldUnit || unit : unit}
                </span>
                <span className="text-sm font-semibold text-foreground tabular-nums">
                  {costSummary.unitHpp > 0
                    ? `${costSummary.usesEstimate ? "~" : ""}${formatRupiah(costSummary.unitHpp)}`
                    : "-"}
                </span>
              </div>

              {isSellable && (
                <>
                  <div>
                    <span className="text-[11px] text-muted-foreground block">
                      Harga Jual
                    </span>
                    <span className="text-sm font-semibold text-foreground tabular-nums">
                      {sellingPriceNum > 0 ? formatRupiah(sellingPriceNum) : "-"}
                    </span>
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    <span className="text-[11px] text-muted-foreground block">
                      Margin Kotor
                    </span>
                    {sellingPriceNum > 0 && costSummary.unitHpp > 0 ? (
                      <span
                        className={cn(
                          "text-sm font-semibold tabular-nums",
                          costSummary.grossMargin >= 0
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-rose-700 dark:text-rose-400"
                        )}
                      >
                        {formatRupiah(costSummary.grossMargin)}{" "}
                        <span className="text-[11px] font-normal text-muted-foreground">
                          ({(100 - costSummary.foodCostPct).toFixed(1)}%)
                        </span>
                      </span>
                    ) : (
                      <span className="text-sm text-muted-foreground">-</span>
                    )}
                  </div>
                </>
              )}
            </div>

            <DialogFooter className="pt-3 border-t border-border/70 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
              <button
                type="button"
                onClick={onSwitchToFull}
                className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 text-center sm:text-left min-h-[36px] sm:min-h-0"
              >
                Buka Mode Lengkap
              </button>
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={closeGuard.requestClose}
                  className="min-h-[44px] sm:min-h-[36px] px-4 text-xs"
                >
                  Batal
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={isSubmitting || !name.trim()}
                  className="min-h-[44px] sm:min-h-[36px] px-5 text-xs font-semibold"
                >
                  {isSubmitting
                    ? "Menyimpan..."
                    : editingMenu
                    ? "Simpan Perubahan"
                    : "Simpan Resep"}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DirtyCloseConfirmDialog
        open={closeGuard.confirmOpen}
        onOpenChange={closeGuard.setConfirmOpen}
        onConfirmDiscard={closeGuard.confirmDiscard}
        onCancel={closeGuard.cancelDiscard}
      />
    </>
  );
};
