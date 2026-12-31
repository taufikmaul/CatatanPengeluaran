import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import {
  api,
  autoFillMasterRecipeUnits,
  enqueueMergeMasterItems,
  enqueueBatchMergeMasterItems,
  downloadMasterItemCsvTemplate,
  bulkCreateMasterItemsStructured,
  importMasterItemsCsv,
} from "@/lib/api";
import {
  BulkRowImportDialog,
  type BulkRowColumn,
} from "@/components/common/BulkRowImportDialog";
import { CsvTemplateImportDialog } from "@/components/common/CsvTemplateImportDialog";
import { buildMergedPackagingPreview } from "@/lib/mergePackagingPreview";
import {
  PackagingVariantsEditor,
  type EditablePackagingVariant,
  createDefaultPackagingVariant,
  toEditableVariants,
  buildItemUnitPayload,
} from "./PackagingVariantsEditor";
import {
  SimpleMasterItemDialog,
  type SimpleMasterItemSubmitPayload,
} from "./SimpleMasterItemDialog";
import { ViewModeToggle } from "@/components/common/ViewModeToggle";
import { useCatalogSimpleMode } from "@/hooks/useCatalogSimpleMode";
import {
  MasterItem,
  DuplicatePair,
  MasterItemAuditResponse,
  MasterItemMergeRequest,
} from "@/types";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { AdaptiveSelect } from "@/components/ui/searchable-select";
import { DataTable } from "@/components/common/DataTable";
import { SearchMinCharHint } from "@/components/common/HighlightText";
import { getEffectiveSearchQuery } from "@/lib/searchHighlight";
import {
  LedgerMetricStrip,
  LedgerStateBlock,
} from "@/components/common/LedgerPrimitives";
import {
  dataGridFeatures,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid";
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header";
import { Filters } from "@/components/reui/filters/filters";
import type { FilterField, FilterQuery, FilterNode } from "@/components/reui/filters/filters-types";
import { createFilterQuery, createFilterRule, isFilterRule } from "@/components/reui/filters/filters-query";
import { ColumnDef, useTable, PaginationState } from "@tanstack/react-table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { formatRupiah, formatUnitRupiah, formatDateId } from "@/lib/formatters";
import { formatConversionQty } from "@/lib/packagingConversion";
import { toast } from "sonner";
import {
  PackageCheck,
  Plus,
  Trash2,
  Edit3,
  Search,
  FileText,
  Check,
  X,
  RefreshCw,
  DatabaseZap,
  LineChart,
  GitMerge,
  SearchCheck,
  CheckCircle2,
  AlertTriangle,
  Layers,
  Sparkles,
  ShieldCheck,
  SlidersHorizontal,
  Table2,
  FileSpreadsheet,
  ChevronDown,
  RotateCcw,
  Scale,
  Receipt,
  CheckCircle,
  MoreHorizontal,
} from "lucide-react";

const RECIPE_UNIT_BASE = ["Gram", "ml", "Pcs", "Butir", "Lembar", "cm"] as const;

interface MasterItemsTabProps {
  categories: string[];
  units?: string[];
  onInspectItemPrice?: (itemName: string, itemId?: number) => void;
  canEdit?: boolean;
  canDelete?: boolean;
}

export const MasterItemsTab: React.FC<MasterItemsTabProps> = ({
  categories,
  units = [
    "Pcs", "Box", "Bungkus", "Pack", "Pouch", "Kg", "Gram", "Dus",
    "Kaleng", "Sak", "Bal", "Botol", "Tray", "Liter", "Roll", "Lembar",
    "Meter", "Ikat", "Butir", "Trans", "Trip"
  ],
  onInspectItemPrice,
  canEdit = true,
  canDelete = false,
}) => {
  const queryClient = useQueryClient();
  const { mode: viewMode, isSimple, setMode: setViewMode } = useCatalogSimpleMode();

  // Form states for single add dialog
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [itemName, setItemName] = useState("");
  const [category, setCategory] = useState(categories[0] || "Bahan Kue");
  const [aliases, setAliases] = useState("");
  const [defaultSupplier, setDefaultSupplier] = useState("");
  const [satuanResep, setSatuanResep] = useState("");

  const recipeUnitOptions = useMemo(
    () => Array.from(new Set([...RECIPE_UNIT_BASE, ...units])),
    [units]
  );

  const perRetailUnitOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...RECIPE_UNIT_BASE,
          "Kg",
          "Ons",
          "Liter",
          "Lusin",
          "Kodi",
          "Gross",
          "Meter",
          ...units,
        ])
      ),
    [units]
  );

  // Bulk import state
  const [showBulkBox, setShowBulkBox] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkCategory, setBulkCategory] = useState(categories[0] || "Bahan Kue");
  const [isBulkFormOpen, setIsBulkFormOpen] = useState(false);
  const [isCsvImportOpen, setIsCsvImportOpen] = useState(false);

  type BulkMasterItemRow = {
    item_name: string;
    category: string;
    satuan_beli: string;
    tipe_satuan: "keduanya" | "paket" | "ecer";
    isi_paket: string;
    satuan_ecer: string;
    satuan_resep: string;
    konversi_resep: string;
    default_supplier: string;
    aliases: string;
  };

  const masterItemBulkColumns: BulkRowColumn<BulkMasterItemRow>[] = [
    { key: "item_name", label: "Nama Item Baku *", type: "text", required: true, placeholder: "Susu Carnation", widthClass: "min-w-[180px]" },
    {
      key: "category",
      label: "Kategori",
      type: "select",
      widthClass: "min-w-[140px]",
      options: (categories.length ? categories : ["Bahan Kue"]).map((c) => ({ value: c, label: c })),
    },
    {
      key: "satuan_beli",
      label: "Satuan Beli",
      type: "select",
      widthClass: "min-w-[115px]",
      options: units.map((u) => ({ value: u, label: u })),
    },
    {
      key: "tipe_satuan",
      label: "Tipe Satuan",
      type: "select",
      widthClass: "min-w-[130px]",
      options: [
        { value: "keduanya", label: "Paket & Ecer" },
        { value: "paket", label: "Hanya Paket" },
        { value: "ecer", label: "Hanya Ecer" },
      ],
    },
    { key: "isi_paket", label: "Isi Paket", type: "text", placeholder: "12 pcs", widthClass: "min-w-[110px]" },
    {
      key: "satuan_ecer",
      label: "Satuan Ecer",
      type: "select",
      widthClass: "min-w-[115px]",
      options: units.map((u) => ({ value: u, label: u })),
    },
    {
      key: "satuan_resep",
      label: "Satuan Resep",
      type: "select",
      widthClass: "min-w-[115px]",
      options: [{ value: "", label: "Otomatis" }, ...recipeUnitOptions.map((u) => ({ value: u, label: u }))],
    },
    { key: "konversi_resep", label: "Konversi Resep", type: "text", placeholder: "mis. 1000", widthClass: "min-w-[115px]" },
    { key: "default_supplier", label: "Supplier Default", type: "text", placeholder: "Toko Makmur", widthClass: "min-w-[140px]" },
    { key: "aliases", label: "Alias", type: "text", placeholder: "alias1, alias2", widthClass: "min-w-[150px]" },
  ];

  const createEmptyMasterItemRow = (): BulkMasterItemRow => ({
    item_name: "",
    category: categories[0] || "Bahan Kue",
    satuan_beli: units[0] || "Pcs",
    tipe_satuan: "keduanya",
    isi_paket: "",
    satuan_ecer: units[0] || "Pcs",
    satuan_resep: "",
    konversi_resep: "",
    default_supplier: "-",
    aliases: "",
  });

  // Search & filter
  const [search, setSearch] = useState("");
  const [filterCat, setFilterCat] = useState("");
  const [filterRecipeStatus, setFilterRecipeStatus] = useState<"" | "configured" | "unconfigured">("");
  const [filterTipeSatuan, setFilterTipeSatuan] = useState<"" | "keduanya" | "paket" | "ecer">("");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Edit dialog state
  const [editingItem, setEditingItem] = useState<MasterItem | null>(null);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [addPackagings, setAddPackagings] = useState<EditablePackagingVariant[]>(() => [
    createDefaultPackagingVariant(),
  ]);
  const [editPackagings, setEditPackagings] = useState<EditablePackagingVariant[]>([]);
  const [editForm, setEditForm] = useState({
    item_name: "",
    category: "",
    aliases: "",
    default_supplier: "",
    satuan_resep: "",
    estimated_price: "",
  });
  const [initialAddSnapshot, setInitialAddSnapshot] = useState<string | null>(null);
  const [initialEditSnapshot, setInitialEditSnapshot] = useState<string | null>(null);

  const currentAddSnapshot = JSON.stringify({
    itemName,
    category,
    aliases,
    defaultSupplier,
    satuanResep,
    addPackagings,
  });
  const currentEditSnapshot = JSON.stringify({ editForm, editPackagings });

  useEffect(() => {
    if (!isAddDialogOpen) {
      setInitialAddSnapshot(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setInitialAddSnapshot((prev) => prev ?? currentAddSnapshot);
    }, 40);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAddDialogOpen]);

  useEffect(() => {
    if (!isEditDialogOpen) {
      setInitialEditSnapshot(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setInitialEditSnapshot((prev) => prev ?? currentEditSnapshot);
    }, 40);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditDialogOpen, editingItem]);

  const addMasterCloseGuard = useDirtyCloseConfirm(
    Boolean(isAddDialogOpen && initialAddSnapshot !== null && currentAddSnapshot !== initialAddSnapshot),
    () => setIsAddDialogOpen(false)
  );
  const editMasterCloseGuard = useDirtyCloseConfirm(
    Boolean(isEditDialogOpen && initialEditSnapshot !== null && currentEditSnapshot !== initialEditSnapshot),
    () => setIsEditDialogOpen(false)
  );

  const openAddDialog = () => {
    setItemName("");
    setAliases("");
    setDefaultSupplier("");
    setSatuanResep("");
    setAddPackagings([createDefaultPackagingVariant()]);
    setIsAddDialogOpen(true);
  };

  // Audit & Merge state
  const [showAuditModal, setShowAuditModal] = useState(false);
  const [auditMinScore, setAuditMinScore] = useState(0.70);
  const [ignoredPairKeys, setIgnoredPairKeys] = useState<Set<string>>(new Set());

  // Manual table selection for merge
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Merge modal dialog state
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  const [mergeItemsList, setMergeItemsList] = useState<MasterItem[]>([]);
  const [targetItemId, setTargetItemId] = useState<number | null>(null);
  const [customMergeName, setCustomMergeName] = useState("");
  const [customMergeCategory, setCustomMergeCategory] = useState("");
  const [customMergeSupplier, setCustomMergeSupplier] = useState("");
  const [mergeAliasesOption, setMergeAliasesOption] = useState(true);
  const [updateExpensesOption, setUpdateExpensesOption] = useState(true);
  const [runMergeInBackground, setRunMergeInBackground] = useState(false);

  const { data: masterRes, isLoading } = useQuery<{
    ok: boolean;
    data: MasterItem[];
    total: number;
  }>({
    queryKey: ["master-items"],
    queryFn: async () => (await api.get("/master-items")).data,
  });

  const masterItems = masterRes?.data || [];

  // Deep-link support: /master?edit_id=<id> langsung membuka modal edit item terkait (mis. dari AI Steward)
  useEffect(() => {
    if (!masterItems.length || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const rawEditId = params.get("edit_id");
    if (!rawEditId) return;
    const targetId = Number(rawEditId);
    if (!Number.isFinite(targetId)) return;
    const found = masterItems.find((item) => item.id === targetId);
    if (!found) return;
    setSearch(found.item_name);
    setEditingItem(found);
    setEditPackagings(toEditableVariants(found.packagings, found));
    setEditForm({
      item_name: found.item_name,
      category: found.category,
      aliases: found.aliases || "",
      default_supplier: found.default_supplier === "-" ? "" : found.default_supplier,
      satuan_resep: found.satuan_resep || "",
      estimated_price:
        found.estimated_price && found.estimated_price > 0
          ? String(found.estimated_price)
          : "",
    });
    setIsEditDialogOpen(true);
    params.delete("edit_id");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", nextUrl);
  }, [masterItems]);

  const effectiveSearch = useMemo(() => getEffectiveSearchQuery(search), [search]);

  const filteredItems = useMemo(() => {
    return masterItems.filter((item) => {
      if (filterCat && item.category !== filterCat) return false;
      const isConfigured = Boolean(
        item.satuan_resep && item.konversi_resep && item.konversi_resep > 0
      );
      if (filterRecipeStatus === "configured" && !isConfigured) return false;
      if (filterRecipeStatus === "unconfigured" && isConfigured) return false;
      if (filterTipeSatuan && item.tipe_satuan !== filterTipeSatuan) return false;
      if (effectiveSearch) {
        const q = effectiveSearch.toLowerCase();
        return (
          item.item_name.toLowerCase().includes(q) ||
          (item.aliases || "").toLowerCase().includes(q) ||
          (item.default_supplier || "").toLowerCase().includes(q) ||
          (item.satuan_beli || "").toLowerCase().includes(q) ||
          (item.isi_paket || "").toLowerCase().includes(q) ||
          (item.satuan_ecer || "").toLowerCase().includes(q) ||
          (item.satuan_resep || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [masterItems, filterCat, filterRecipeStatus, filterTipeSatuan, effectiveSearch]);

  // Bento living metrics computation
  const bentoStats = useMemo(() => {
    const total = masterItems.length;
    if (total === 0) {
      return {
        total: 0,
        configuredCount: 0,
        unconfiguredCount: 0,
        configuredPct: 0,
        activeInTxCount: 0,
        categoriesCount: 0,
      };
    }
    let configuredCount = 0;
    let activeInTxCount = 0;
    const catSet = new Set<string>();

    for (const item of masterItems) {
      if (item.category) catSet.add(item.category);
      if (item.satuan_resep && item.konversi_resep && item.konversi_resep > 0) {
        configuredCount++;
      }
      if (item.tx_count && item.tx_count > 0) {
        activeInTxCount++;
      }
    }

    const unconfiguredCount = total - configuredCount;
    const configuredPct = Math.round((configuredCount / total) * 100);

    return {
      total,
      configuredCount,
      unconfiguredCount,
      configuredPct,
      activeInTxCount,
      categoriesCount: catSet.size,
    };
  }, [masterItems]);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["master-items"] });
    queryClient.invalidateQueries({ queryKey: ["suggestions"] });
    queryClient.invalidateQueries({ queryKey: ["price-history"] });
    queryClient.invalidateQueries({ queryKey: ["expenses"] });
    queryClient.invalidateQueries({ queryKey: ["report"] });
    queryClient.invalidateQueries({ queryKey: ["master-items-audit"] });
    queryClient.invalidateQueries({ queryKey: ["menus"] });
    queryClient.invalidateQueries({ queryKey: ["menus-all-for-recipe"] });
  };

  const addMutation = useMutation({
    mutationFn: async () => {
      const derived = buildItemUnitPayload(addPackagings, satuanResep);
      return (
        await api.post("/master-items", {
          item_name: itemName,
          category,
          aliases,
          default_supplier: defaultSupplier || "-",
          satuan_beli: derived.satuan_beli,
          tipe_satuan: derived.tipe_satuan,
          isi_paket: derived.isi_paket,
          satuan_ecer: derived.satuan_ecer,
          satuan_resep: derived.satuan_resep,
          konversi_resep: derived.konversi_resep,
          ...(derived.packagings.length > 0 ? { packagings: derived.packagings } : {}),
        })
      ).data;
    },
    onSuccess: () => {
      toast.success("Item baku berhasil disimpan!");
      setIsAddDialogOpen(false);
      setItemName("");
      setAliases("");
      setDefaultSupplier("");
      setSatuanResep("");
      setAddPackagings([createDefaultPackagingVariant()]);
      invalidateAll();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal menyimpan item baku");
    },
  });

  const bulkMutation = useMutation({
    mutationFn: async () => {
      return (
        await api.post("/master-items/bulk", {
          raw_text: bulkText,
          default_category: bulkCategory,
        })
      ).data;
    },
    onSuccess: (res) => {
      toast.success(
        `Berhasil memproses daftar! (+${res.added} baru, ${res.updated} diperbarui)`
      );
      setBulkText("");
      setShowBulkBox(false);
      invalidateAll();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal mengimpor daftar item");
    },
  });

  const bulkFormMutation = useMutation({
    mutationFn: ({ rows, updateExisting }: { rows: BulkMasterItemRow[]; updateExisting: boolean }) =>
      bulkCreateMasterItemsStructured(
        rows.map((r) => {
          const parsedKonv = Number(String(r.konversi_resep || "").replace(",", "."));
          return {
            item_name: r.item_name.trim(),
            category: r.category || categories[0] || "Bahan Kue",
            satuan_beli: r.satuan_beli || "Pcs",
            tipe_satuan: r.tipe_satuan || "keduanya",
            isi_paket: r.isi_paket.trim(),
            satuan_ecer: r.satuan_ecer || "Pcs",
            satuan_resep: r.satuan_resep?.trim() || null,
            konversi_resep: parsedKonv > 0 ? parsedKonv : null,
            default_supplier: r.default_supplier.trim() || "-",
            aliases: r.aliases.trim(),
          };
        }),
        categories[0] || "Bahan Kue",
        updateExisting
      ),
    onSuccess: (res) => {
      toast.success(
        res.message || `Berhasil memproses katalog (+${res.added} baru, ${res.updated} diperbarui).`
      );
      setIsBulkFormOpen(false);
      invalidateAll();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyimpan katalog item masal.");
    },
  });

  const csvImportMutation = useMutation({
    mutationFn: ({ file, updateExisting }: { file: File; updateExisting: boolean }) =>
      importMasterItemsCsv(file, categories[0] || "Bahan Kue", updateExisting),
    onSuccess: (res) => {
      toast.success(res.message || `+${res.added} item diimpor, ${res.updated} diperbarui.`);
      setIsCsvImportOpen(false);
      invalidateAll();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mengimpor CSV master item.");
    },
  });

  const syncExistingMutation = useMutation({
    mutationFn: async () => {
      return (await api.post("/master-items/sync-existing")).data;
    },
    onSuccess: (res) => {
      if (res.matched_count > 0) {
        toast.success(
          `✨ ${res.matched_count} transaksi lama berhasil dicocokkan ke Nama Item Baku!`
        );
      } else {
        toast.info("Semua transaksi sudah sesuai atau belum ada yang cocok.");
      }
      invalidateAll();
    },
    onError: () => {
      toast.error("Gagal mencocokkan transaksi lama");
    },
  });

  const importHistoryMutation = useMutation({
    mutationFn: async () => {
      return (await api.post("/master-items/import-from-history")).data;
    },
    onSuccess: (res) => {
      if (res.added > 0) {
        toast.success(
          `⚡ Berhasil menarik ${res.added} nama barang unik dari histori transaksi!`
        );
      } else {
        toast.info("Semua barang di histori transaksi sudah terdaftar di Master Item.");
      }
      invalidateAll();
    },
    onError: () => {
      toast.error("Gagal menarik data dari histori transaksi");
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, payload }: { id: number; payload: any }) => {
      return (await api.put(`/master-items/${id}`, payload)).data;
    },
    onSuccess: () => {
      toast.success("Item baku diperbarui");
      setEditingItem(null);
      setIsEditDialogOpen(false);
      invalidateAll();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal memperbarui item baku");
    },
  });

  const autoFillRecipeMutation = useMutation({
    mutationFn: () => autoFillMasterRecipeUnits(),
    onSuccess: (res) => {
      toast.success(res.message || "Satuan resep berhasil diisi otomatis.");
      invalidateAll();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal mengisi otomatis satuan resep.");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      return (await api.delete(`/master-items/${id}`)).data;
    },
    onSuccess: () => {
      toast.success("Item baku dihapus");
      invalidateAll();
    },
  });

  // Audit Duplikat Query
  const {
    data: auditRes,
    isLoading: isAuditing,
    refetch: refetchAudit,
  } = useQuery<MasterItemAuditResponse>({
    queryKey: ["master-items-audit", auditMinScore],
    queryFn: async () =>
      (await api.get(`/master-items/audit-duplicates?min_score=${auditMinScore}`)).data,
    enabled: showAuditModal,
  });

  // Merge Items Mutation (Instant)
  const mergeMutation = useMutation({
    mutationFn: async (payload: MasterItemMergeRequest) => {
      return (await api.post("/master-items/merge", payload)).data;
    },
    onSuccess: (res) => {
      const extras: string[] = [];
      if (res.packagings_moved) extras.push(`${res.packagings_moved} varian kemasan dipindahkan`);
      if (res.packagings_deduped) extras.push(`${res.packagings_deduped} varian identik disatukan`);
      if (res.menu_ingredients_reassigned) extras.push(`${res.menu_ingredients_reassigned} resep menu dialihkan`);
      toast.success(
        [res.message || "Berhasil menggabungkan item!", extras.join(", ")].filter(Boolean).join(" ")
      );
      setMergeDialogOpen(false);
      setSelectedIds([]);
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ["master-items-audit"] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal menggabungkan item baku");
    },
  });

  // Batch Merge Mutation (Background Queue)
  const batchMergeMutation = useMutation({
    mutationFn: async (merges: any[]) => {
      return await enqueueBatchMergeMasterItems(merges);
    },
    onSuccess: (data) => {
      toast.success(
        `Tugas penggabungan massal berhasil didaftarkan ke antrean latar belakang (#${data.id}).`
      );
      setShowAuditModal(false);
      queryClient.invalidateQueries({ queryKey: ["background-jobs"] });
      queryClient.invalidateQueries({ queryKey: ["master-items"] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal mendaftarkan penggabungan massal");
    },
  });

  const handleBatchMergeAllSuggested = () => {
    if (auditPairs.length === 0) return;
    const count = auditPairs.length;
    if (
      !confirm(
        `Gabungkan ${count} pasang item duplikat sekaligus sesuai rekomendasi sistem? Tugas ini akan dieksekusi secara asinkron di antrean latar belakang.`
      )
    ) {
      return;
    }

    const merges = auditPairs.map((pair) => {
      const isAPrimary = pair.suggested_primary_id === pair.item_a.id;
      const target = isAPrimary ? pair.item_a : pair.item_b;
      const source = isAPrimary ? pair.item_b : pair.item_a;
      return {
        target_item_id: target.id,
        source_item_ids: [source.id],
        custom_name: target.item_name,
        custom_category: target.category,
        custom_supplier: target.default_supplier === "-" ? undefined : target.default_supplier,
        merge_aliases: true,
        update_expenses: true,
      };
    });

    batchMergeMutation.mutate(merges);
  };

  const openMergeDialogForItems = (items: MasterItem[], defaultPrimaryId?: number) => {
    if (items.length < 2) return;
    setMergeItemsList(items);

    const primary =
      (defaultPrimaryId ? items.find((i) => i.id === defaultPrimaryId) : null) ||
      [...items].sort((a, b) => (b.tx_count || 0) - (a.tx_count || 0))[0] ||
      items[0];

    setTargetItemId(primary.id);
    setCustomMergeName(primary.item_name);
    setCustomMergeCategory(primary.category || categories[0] || "Bahan Kue");
    setCustomMergeSupplier(primary.default_supplier === "-" ? "" : primary.default_supplier || "");
    setMergeAliasesOption(true);
    setUpdateExpensesOption(true);
    setRunMergeInBackground(false);
    setMergeDialogOpen(true);
  };

  const handleSelectPrimaryTarget = (item: MasterItem) => {
    setTargetItemId(item.id);
    setCustomMergeName(item.item_name);
    if (item.category) setCustomMergeCategory(item.category);
    if (item.default_supplier && item.default_supplier !== "-") {
      setCustomMergeSupplier(item.default_supplier);
    }
  };

  const handleExecuteMerge = async () => {
    if (!targetItemId) {
      toast.error("Pilih salah satu item sebagai item baku utama!");
      return;
    }
    const sourceIds = mergeItemsList.map((i) => i.id).filter((id) => id !== targetItemId);
    if (sourceIds.length === 0) {
      toast.error("Minimal harus ada satu item duplikat yang digabungkan!");
      return;
    }

    const payload: MasterItemMergeRequest = {
      target_item_id: targetItemId,
      source_item_ids: sourceIds,
      custom_name: customMergeName.trim() || undefined,
      custom_category: customMergeCategory.trim() || undefined,
      custom_supplier: customMergeSupplier.trim() || undefined,
      merge_aliases: mergeAliasesOption,
      update_expenses: updateExpensesOption,
    };

    if (runMergeInBackground) {
      try {
        const job = await enqueueMergeMasterItems(payload);
        toast.success(`Penggabungan item didaftarkan ke antrean latar belakang (#${job.id}).`);
        setMergeDialogOpen(false);
        setSelectedIds([]);
        queryClient.invalidateQueries({ queryKey: ["background-jobs"] });
      } catch (err: any) {
        toast.error(err.response?.data?.detail || "Gagal mendaftarkan tugas penggabungan");
      }
    } else {
      mergeMutation.mutate(payload);
    }
  };

  const toggleSelectItem = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleToggleSelectAllVisible = () => {
    const visibleIds = filteredItems.map((i) => i.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const auditPairs = useMemo(() => {
    if (!auditRes?.pairs) return [];
    return auditRes.pairs.filter((p) => {
      const key = `${Math.min(p.item_a.id, p.item_b.id)}-${Math.max(p.item_a.id, p.item_b.id)}`;
      return !ignoredPairKeys.has(key);
    });
  }, [auditRes, ignoredPairKeys]);

  const ignorePair = (itemAId: number, itemBId: number) => {
    const key = `${Math.min(itemAId, itemBId)}-${Math.max(itemAId, itemBId)}`;
    setIgnoredPairKeys((prev) => new Set([...prev, key]));
  };

  const startEdit = (item: MasterItem) => {
    setEditingItem(item);
    setEditPackagings(toEditableVariants(item.packagings, item));
    setEditForm({
      item_name: item.item_name,
      category: item.category,
      aliases: item.aliases || "",
      default_supplier: item.default_supplier === "-" ? "" : item.default_supplier,
      satuan_resep: item.satuan_resep || "",
      estimated_price:
        item.estimated_price && item.estimated_price > 0
          ? String(item.estimated_price)
          : "",
    });
    setIsEditDialogOpen(true);
  };

  const editUnitPreview = useMemo(
    () => buildItemUnitPayload(editPackagings, editForm.satuan_resep),
    [editPackagings, editForm.satuan_resep]
  );

  const editHasLatestPrice = Boolean(editingItem && editingItem.last_unit_price > 0);
  const editEstimatedPriceRaw = editForm.estimated_price.trim();
  const editParsedEstimatedPrice =
    editEstimatedPriceRaw === "" ? 0 : Number(editEstimatedPriceRaw);
  const editActivePurchaseUnit =
    editUnitPreview.satuan_beli || editingItem?.satuan_beli || "Pcs";
  const editActiveRecipeUnit = editUnitPreview.satuan_resep || "";
  const editActiveKonversi = editUnitPreview.konversi_resep || 0;
  const editConversionUnchanged = Boolean(
    editingItem &&
      editingItem.konversi_resep &&
      editActiveKonversi > 0 &&
      Math.abs(editActiveKonversi - editingItem.konversi_resep) < 1e-6 &&
      editActiveRecipeUnit.toLowerCase() === (editingItem.satuan_resep || "").toLowerCase() &&
      editActivePurchaseUnit.toLowerCase() === (editingItem.satuan_beli || "").toLowerCase()
  );
  const editLiveRecipeUnitPrice = useMemo(() => {
    if (!editingItem) return null;
    if (editHasLatestPrice) {
      if (
        editConversionUnchanged &&
        editingItem.recipe_unit_price &&
        editingItem.recipe_unit_price > 0
      ) {
        return editingItem.recipe_unit_price;
      }
      if (editActiveKonversi > 0) {
        return editingItem.last_unit_price / editActiveKonversi;
      }
      return null;
    }
    if (
      Number.isFinite(editParsedEstimatedPrice) &&
      editParsedEstimatedPrice > 0 &&
      editActiveKonversi > 0
    ) {
      return editParsedEstimatedPrice / editActiveKonversi;
    }
    return null;
  }, [
    editingItem,
    editHasLatestPrice,
    editConversionUnchanged,
    editActiveKonversi,
    editParsedEstimatedPrice,
  ]);

  const [tablePagination, setTablePagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 25,
  });

  const masterFilterFields: FilterField[] = useMemo(
    () => [
      {
        id: "category",
        label: "Kategori",
        type: "select",
        options: categories.map((c) => ({ label: c, value: c })),
      },
      {
        id: "recipe_status",
        label: "Status Satuan Resep",
        type: "select",
        options: [
          { label: "Sudah Diatur", value: "configured" },
          { label: "Belum Diatur", value: "unconfigured" },
        ],
      },
      {
        id: "tipe_satuan",
        label: "Tipe Satuan",
        type: "select",
        options: [
          { label: "Paket & Ecer", value: "keduanya" },
          { label: "Hanya Paket", value: "paket" },
          { label: "Hanya Ecer", value: "ecer" },
        ],
      },
    ],
    [categories]
  );

  const masterFilterQuery = useMemo(() => {
    const rules = [];
    if (filterCat) {
      rules.push(createFilterRule({ id: "rule-cat", path: ["category"], operator: "is", value: filterCat }));
    }
    if (filterRecipeStatus) {
      rules.push(
        createFilterRule({
          id: "rule-recipe-status",
          path: ["recipe_status"],
          operator: "is",
          value: filterRecipeStatus,
        })
      );
    }
    if (filterTipeSatuan) {
      rules.push(
        createFilterRule({
          id: "rule-tipe-satuan",
          path: ["tipe_satuan"],
          operator: "is",
          value: filterTipeSatuan,
        })
      );
    }
    return createFilterQuery(rules, "and");
  }, [filterCat, filterRecipeStatus, filterTipeSatuan]);

  const handleMasterQueryChange = (nextQuery: FilterQuery) => {
    let newCat = "";
    let newRecipeStatus: "" | "configured" | "unconfigured" = "";
    let newTipeSatuan: "" | "keduanya" | "paket" | "ecer" = "";
    const traverse = (nodes: FilterNode[]) => {
      for (const node of nodes) {
        if (isFilterRule(node)) {
          const fieldId = node.path[0];
          const val = String(node.value ?? "");
          if (fieldId === "category") newCat = val;
          if (fieldId === "recipe_status") {
            if (val === "configured" || val === "unconfigured") newRecipeStatus = val;
          }
          if (fieldId === "tipe_satuan") {
            if (val === "keduanya" || val === "paket" || val === "ecer") newTipeSatuan = val;
          }
        } else if (node.rules) {
          traverse(node.rules);
        }
      }
    };
    if (nextQuery?.rules) traverse(nextQuery.rules);
    setFilterCat(newCat);
    setFilterRecipeStatus(newRecipeStatus);
    setFilterTipeSatuan(newTipeSatuan);
  };

  const addSimpleMutation = useMutation({
    mutationFn: async (payload: SimpleMasterItemSubmitPayload) => {
      return (await api.post("/master-items", payload)).data;
    },
    onSuccess: () => {
      toast.success("Item berhasil disimpan!");
      setIsAddDialogOpen(false);
      invalidateAll();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal menyimpan item");
    },
  });

  const masterColumns = useMemo<ColumnDef<DataGridFeatures, MasterItem>[]>(
    () => {
      if (isSimple) {
        return [
          {
            accessorKey: "item_name",
            id: "item_name",
            header: ({ column }) => <DataGridColumnHeader title="Nama Item" column={column} />,
            cell: ({ row }) => {
              const item = row.original;
              return onInspectItemPrice ? (
                <button
                  type="button"
                  onClick={() => onInspectItemPrice(item.item_name, item.id)}
                  className="text-left font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                  title="Lihat riwayat harga"
                >
                  {item.item_name}
                </button>
              ) : (
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {item.item_name}
                </span>
              );
            },
            size: 230,
            enableSorting: true,
          },
          {
            accessorKey: "category",
            id: "category",
            header: ({ column }) => <DataGridColumnHeader title="Kategori" column={column} />,
            cell: ({ row }) => (
              <Badge variant="outline" className="text-[10px] font-medium">
                {row.original.category}
              </Badge>
            ),
            size: 130,
            enableSorting: true,
          },
          {
            id: "konversi_simple",
            header: () => <span>Konversi</span>,
            cell: ({ row }) => {
              const item = row.original;
              const hasRecipe = Boolean(
                item.satuan_resep && item.konversi_resep && item.konversi_resep > 0
              );
              if (!hasRecipe) {
                return (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-slate-500">Belum diatur</span>
                    {canEdit && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => startEdit(item)}
                        className="h-6 px-2 text-[10px]"
                      >
                        Atur
                      </Button>
                    )}
                  </div>
                );
              }
              return (
                <span className="text-xs text-slate-800 dark:text-slate-200 tabular-nums">
                  1 {item.satuan_beli || "Pcs"} = {formatConversionQty(item.konversi_resep!)}{" "}
                  {item.satuan_resep}
                </span>
              );
            },
            size: 170,
          },
          {
            accessorKey: "last_unit_price",
            id: "last_unit_price",
            header: ({ column }) => (
              <DataGridColumnHeader
                title="Harga Terakhir"
                column={column}
                className="justify-end text-right"
              />
            ),
            cell: ({ row }) => {
              const item = row.original;
              if (item.last_unit_price > 0) {
                return (
                  <div className="text-right font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatRupiah(item.last_unit_price)}
                  </div>
                );
              }
              if (item.estimated_price && item.estimated_price > 0) {
                return (
                  <div
                    className="text-right tabular-nums text-slate-700 dark:text-slate-300"
                    title="Harga perkiraan"
                  >
                    ~{formatRupiah(item.estimated_price)}
                  </div>
                );
              }
              return <div className="text-right text-slate-400">-</div>;
            },
            size: 125,
            enableSorting: true,
          },
          {
            id: "recipe_unit_price",
            header: () => <div className="text-right">Harga / Resep</div>,
            cell: ({ row }) => {
              const item = row.original;
              const isEst = item.price_source === "estimated" && item.last_unit_price <= 0;
              const unitPrice =
                item.recipe_unit_price ??
                (item.last_unit_price > 0 && item.konversi_resep
                  ? item.last_unit_price / item.konversi_resep
                  : item.estimated_price && item.estimated_price > 0 && item.konversi_resep
                  ? item.estimated_price / item.konversi_resep
                  : 0);
              if (!(unitPrice > 0 && item.satuan_resep)) {
                return <div className="text-right text-slate-400">-</div>;
              }
              return (
                <div
                  className="text-right text-xs font-medium tabular-nums text-slate-800 dark:text-slate-200"
                  title={isEst ? "Estimasi dari harga perkiraan" : "Dari harga belanja terakhir"}
                >
                  {isEst ? "~" : ""}
                  {formatUnitRupiah(unitPrice)} / {item.satuan_resep}
                </div>
              );
            },
            size: 135,
          },
          {
            id: "actions",
            header: () => <div className="text-right">Aksi</div>,
            cell: ({ row }) => {
              const item = row.original;
              return (
                <div className="flex items-center justify-end gap-1">
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => startEdit(item)}
                      className="h-7 px-2 text-xs text-slate-600 hover:text-blue-600"
                      title="Edit item"
                    >
                      Edit
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => deleteMutation.mutate(item.id)}
                      className="h-7 w-7 p-0 text-slate-500 hover:text-rose-600"
                      title="Hapus"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>
              );
            },
            size: 95,
          },
        ] as ColumnDef<DataGridFeatures, MasterItem>[];
      }

      return [
      ...(canDelete
        ? [
            {
              id: "select",
              header: () => (
                <div className="w-10 text-center">
                  <input
                    type="checkbox"
                    aria-label="Pilih semua item yang tampil"
                    checked={
                      filteredItems.length > 0 &&
                      filteredItems.every((i) => selectedIds.includes(i.id))
                    }
                    onChange={handleToggleSelectAllVisible}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-3.5 w-3.5"
                  />
                </div>
              ),
              cell: ({ row }: { row: { original: MasterItem } }) => {
                const item = row.original;
                const isSelected = selectedIds.includes(item.id);
                return (
                  <div className="w-10 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Pilih ${item.item_name}`}
                      checked={isSelected}
                      onChange={() => toggleSelectItem(item.id)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-3.5 w-3.5"
                    />
                  </div>
                );
              },
              size: 50,
            } as ColumnDef<DataGridFeatures, MasterItem>,
          ]
        : []),
      {
        accessorKey: "item_name",
        id: "item_name",
        header: ({ column }) => <DataGridColumnHeader title="Nama Item Baku" column={column} />,
        cell: ({ row }) => {
          const item = row.original;
          const hasRecipe = Boolean(item.satuan_resep && item.konversi_resep && item.konversi_resep > 0);
          return (
            <div className="flex items-center gap-2">
              {onInspectItemPrice ? (
                <button
                  type="button"
                  onClick={() => onInspectItemPrice(item.item_name, item.id)}
                  className="group/item inline-flex items-center gap-1.5 text-left font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                  title="Buka riwayat harga & perbandingan toko"
                >
                  <span>{item.item_name}</span>
                  <LineChart className="w-3.5 h-3.5 text-slate-400 opacity-0 group-hover/item:opacity-100 transition-opacity" />
                </button>
              ) : (
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {item.item_name}
                </span>
              )}
              {!hasRecipe && (
                <span
                  title="Satuan resep belum diatur"
                  className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                />
              )}
            </div>
          );
        },
        size: 200,
        enableSorting: true,
      },
      {
        accessorKey: "category",
        id: "category",
        header: ({ column }) => <DataGridColumnHeader title="Kategori" column={column} />,
        cell: ({ row }) => (
          <Badge variant="outline" className="text-[10px] font-medium">
            {row.original.category}
          </Badge>
        ),
        size: 130,
        enableSorting: true,
      },
      {
        id: "satuan",
        header: () => <span>Satuan & Kemasan</span>,
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="space-y-0.5 min-w-[140px]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-semibold text-slate-800 text-xs">
                  {item.satuan_beli || "Pcs"}
                </span>
                {item.tipe_satuan === "keduanya" ? (
                  <Badge variant="secondary" className="bg-blue-50 text-blue-700 border-blue-200 text-[10px] px-1.5 py-0 h-4 font-medium">
                    Paket & Ecer
                  </Badge>
                ) : item.tipe_satuan === "paket" ? (
                  <Badge variant="secondary" className="bg-amber-50 text-amber-700 border-amber-200 text-[10px] px-1.5 py-0 h-4 font-medium">
                    Paket
                  </Badge>
                ) : (
                  <Badge variant="secondary" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px] px-1.5 py-0 h-4 font-medium">
                    Ecer
                  </Badge>
                )}
                {item.packagings && item.packagings.length > 1 && (
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 font-medium text-muted-foreground">
                    {item.packagings.length} varian
                  </Badge>
                )}
              </div>
              {item.isi_paket && (
                <div className="text-[11px] text-slate-500 font-normal flex items-center gap-1 flex-wrap pt-0.5">
                  <span className="text-[10px] text-slate-400">Turunan:</span>
                  {item.isi_paket.split(/[,;]\s*/).filter(Boolean).map((p, i) => (
                    <span key={i} className="px-1.5 py-0.2 rounded bg-blue-50 text-blue-700 text-[10px] font-medium border border-blue-200">
                      {p}
                    </span>
                  ))}
                </div>
              )}
              {item.tipe_satuan === "keduanya" && item.satuan_ecer && item.satuan_ecer !== item.satuan_beli && (
                <div className="text-[10px] text-slate-500">
                  Ecer: <span className="text-slate-600 font-medium">{item.satuan_ecer}</span>
                </div>
              )}
            </div>
          );
        },
        size: 190,
      },
      {
        id: "satuan_resep",
        header: () => <span>Satuan Resep (Terkecil)</span>,
        cell: ({ row }) => {
          const item = row.original;
          const hasRecipe = Boolean(
            item.satuan_resep &&
              item.konversi_resep !== null &&
              item.konversi_resep !== undefined &&
              item.konversi_resep > 0
          );
          if (!hasRecipe) {
            return (
              <div className="flex items-center gap-1.5 min-w-[150px]">
                <span className="text-[11px] text-slate-600 italic">
                  Belum diatur
                </span>
                {canEdit && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => startEdit(item)}
                    className="h-6 px-2 text-[10px] rounded-md text-blue-700 border-blue-200 hover:bg-blue-50"
                  >
                    Atur
                  </Button>
                )}
              </div>
            );
          }

          const isEstimatedPrice =
            item.price_source === "estimated" && item.last_unit_price <= 0;
          const computedUnitPrice =
            item.recipe_unit_price ??
            (item.last_unit_price > 0 && item.konversi_resep
              ? item.last_unit_price / item.konversi_resep
              : item.estimated_price && item.estimated_price > 0 && item.konversi_resep
              ? item.estimated_price / item.konversi_resep
              : 0);

          return (
            <div className="space-y-0.5 min-w-[165px]">
              <Badge
                variant="outline"
                className="text-[10px] font-medium px-1.5 py-0.5 bg-emerald-50 text-emerald-900 border-emerald-200 tabular-nums"
              >
                1 {item.satuan_beli || "Pcs"} = {item.konversi_resep}{" "}
                {item.satuan_resep}
              </Badge>
              {computedUnitPrice > 0 && (
                <div
                  className="text-[11px] font-medium text-slate-700 tabular-nums"
                  title={isEstimatedPrice ? "Estimasi dari harga perkiraan" : "Dari harga belanja terakhir"}
                >
                  {isEstimatedPrice ? "~" : ""}
                  {formatUnitRupiah(computedUnitPrice)} / {item.satuan_resep}
                </div>
              )}
            </div>
          );
        },
        size: 195,
      },
      {
        accessorKey: "aliases",
        id: "aliases",
        header: ({ column }) => <DataGridColumnHeader title="Kata Kunci / Alias Struk" column={column} />,
        cell: ({ row }) => {
          const item = row.original;
          return item.aliases ? (
            <div className="flex flex-wrap gap-1">
              {item.aliases.split(",").map((a) => (
                <span
                  key={a}
                  className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[10px]"
                >
                  {a.trim()}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-slate-300">-</span>
          );
        },
        size: 170,
      },
      {
        accessorKey: "default_supplier",
        id: "default_supplier",
        header: ({ column }) => <DataGridColumnHeader title="Toko Default" column={column} />,
        cell: ({ row }) => <span>{row.original.last_supplier || row.original.default_supplier || "-"}</span>,
        size: 140,
        enableSorting: true,
      },
      {
        accessorKey: "last_unit_price",
        id: "last_unit_price",
        header: ({ column }) => <DataGridColumnHeader title="Harga Terakhir" column={column} className="justify-end text-right" />,
        cell: ({ row }) => {
          const item = row.original;
          if (item.last_unit_price > 0) {
            return (
              <div className="text-right font-semibold tabular-nums text-emerald-700">
                {formatRupiah(item.last_unit_price)}
              </div>
            );
          }
          if (item.estimated_price && item.estimated_price > 0) {
            return (
              <div
                className="text-right tabular-nums"
                title="Harga perkiraan (belum ada transaksi belanja)"
              >
                <div className="font-medium text-slate-700">
                  ~{formatRupiah(item.estimated_price)}
                </div>
                <div className="text-[10px] text-slate-500">Perkiraan</div>
              </div>
            );
          }
          return <div className="text-right text-slate-400">-</div>;
        },
        size: 120,
        enableSorting: true,
      },
      {
        accessorKey: "tx_count",
        id: "tx_count",
        header: ({ column }) => <DataGridColumnHeader title="Transaksi" column={column} className="justify-center text-center" />,
        cell: ({ row }) => (
          <div className="text-center">
            <Badge variant="secondary" className="text-[10px]">
              {row.original.tx_count}x
            </Badge>
          </div>
        ),
        size: 90,
        enableSorting: true,
      },
      {
        id: "actions",
        header: () => <div className="text-right">Aksi</div>,
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              {canDelete && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSelectedIds((prev) =>
                      prev.includes(item.id) ? prev : [...prev, item.id]
                    );
                    toast.info(
                      `'${item.item_name}' ditandai. Centang item lain di tabel untuk digabungkan.`
                    );
                  }}
                  className="h-7 w-7 p-0 text-slate-500 hover:text-blue-600"
                  title="Pilih untuk digabung"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                </Button>
              )}
              {canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => startEdit(item)}
                  className="h-7 w-7 p-0 text-slate-500 hover:text-blue-600"
                  title="Edit item"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </Button>
              )}
              {canDelete && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => deleteMutation.mutate(item.id)}
                  className="h-7 w-7 p-0 text-slate-500 hover:text-rose-600"
                  title="Hapus"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          );
        },
        size: 110,
      },
    ];
    },
    [isSimple, filteredItems, selectedIds, categories, units, recipeUnitOptions, canEdit, canDelete, handleToggleSelectAllVisible, toggleSelectItem, onInspectItemPrice, deleteMutation]
  );

  const masterTable = useTable({
    features: dataGridFeatures,
    columns: masterColumns,
    data: filteredItems,
    rowCount: filteredItems.length,
    getRowId: (row) => String(row.id),
    state: {
      pagination: tablePagination,
    },
    onPaginationChange: setTablePagination,
  });

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {/* 1. Editorial Header Strip */}
      <div className="flex items-center sm:items-end justify-between gap-2 flex-wrap">
        <div className="space-y-0.5 min-w-0">
          <h2 className="text-base sm:text-lg font-bold tracking-tight text-[var(--ledger-ink)]">
            {isSimple ? "Item & Satuan" : "Katalog Master Item"}
          </h2>
          <p className="hidden sm:block text-xs text-[var(--ledger-muted)] tabular-nums">
            {isSimple
              ? `${bentoStats.total} item di ${bentoStats.categoriesCount} kategori`
              : `${bentoStats.total} master item di ${bentoStats.categoriesCount} kategori • Standarisasi nama & konversi satuan resep`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 ml-auto sm:ml-0">
          <ViewModeToggle mode={viewMode} onChange={setViewMode} />
          {!isSimple && canDelete && (
            <>
              {/* Mobile (< sm): Single Unified Tools & Import Sub-Menu */}
              <div className="sm:hidden">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 px-2.5 rounded-lg text-xs font-semibold gap-1 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                      <span>Alat</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-56 rounded-xl border border-[color:var(--ledger-hairline)] p-1.5 shadow-xl bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                  >
                    <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                      Alat, Audit &amp; Impor
                    </DropdownMenuLabel>
                    <DropdownMenuItem
                      onClick={() => setIsBulkFormOpen(true)}
                      className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                    >
                      <Table2 className="w-3.5 h-3.5 text-blue-500" />
                      <span>Form Input Masal</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setIsCsvImportOpen(true)}
                      className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
                      <span>Import dari CSV</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setShowBulkBox((v) => !v)}
                      className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-amber-500" />
                      <span>{showBulkBox ? "Tutup Form Paste" : "Paste Teks Sekaligus"}</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => {
                        setShowAuditModal(true);
                        refetchAudit();
                      }}
                      className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                    >
                      <SearchCheck className="w-3.5 h-3.5 text-amber-500" />
                      <span>Audit Item Duplikat</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={autoFillRecipeMutation.isPending || masterItems.length === 0}
                      onClick={() => autoFillRecipeMutation.mutate()}
                      className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Auto-Isi Satuan Resep</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={importHistoryMutation.isPending}
                      onClick={() => importHistoryMutation.mutate()}
                      className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                    >
                      <DatabaseZap className="w-3.5 h-3.5 text-blue-500" />
                      <span>Tarik dari Histori Belanja</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={syncExistingMutation.isPending || masterItems.length === 0}
                      onClick={() => syncExistingMutation.mutate()}
                      className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Cocokkan Transaksi ({masterItems.length})</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Desktop (sm+): Separate Alat & Import Dropdowns */}
              <div className="hidden sm:contents">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 rounded-lg text-xs font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                  >
                    <DatabaseZap className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Alat &amp; Audit</span>
                    <ChevronDown className="w-3 h-3 opacity-80" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 rounded-xl border border-[color:var(--ledger-hairline)] p-1.5 shadow-lg bg-[var(--ledger-surface)] text-[var(--ledger-ink)]">
                  <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                    Pemeliharaan &amp; Deteksi
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    disabled={importHistoryMutation.isPending}
                    onClick={() => importHistoryMutation.mutate()}
                    className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
                  >
                    <DatabaseZap className="w-3.5 h-3.5 text-blue-500" />
                    <div>
                      <div className="font-medium">
                        {importHistoryMutation.isPending ? "Menarik data..." : "Tarik dari Histori Transaksi"}
                      </div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Ekstrak item dari struk belanja lama</div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setShowAuditModal(true);
                      refetchAudit();
                    }}
                    className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
                  >
                    <SearchCheck className="w-3.5 h-3.5 text-amber-500" />
                    <div>
                      <div className="font-medium">Audit Item Duplikat</div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Deteksi kesamaan &amp; gabungkan item</div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={autoFillRecipeMutation.isPending || masterItems.length === 0}
                    onClick={() => autoFillRecipeMutation.mutate()}
                    className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                    <div>
                      <div className="font-medium">
                        {autoFillRecipeMutation.isPending
                          ? "Mengisi satuan resep..."
                          : "Auto-Isi Satuan Resep"}
                      </div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Turunkan satuan terkecil dari satuan beli</div>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 rounded-lg text-xs font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                  >
                    <Table2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Import &amp; Masal</span>
                    <ChevronDown className="w-3 h-3 opacity-80" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 rounded-xl border border-[color:var(--ledger-hairline)] p-1.5 shadow-lg bg-[var(--ledger-surface)] text-[var(--ledger-ink)]">
                  <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                    Pilihan Input Massal
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    onClick={() => setIsBulkFormOpen(true)}
                    className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
                  >
                    <Table2 className="w-3.5 h-3.5 text-blue-500" />
                    <div>
                      <div className="font-medium">Form Input Masal</div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Input spreadsheet interaktif</div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => setIsCsvImportOpen(true)}
                    className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
                    <div>
                      <div className="font-medium">Import dari CSV</div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Upload template file CSV</div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator className="my-1 border-[color:var(--ledger-hairline)]" />
                  <DropdownMenuItem
                    onClick={() => setShowBulkBox((v) => !v)}
                    className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
                  >
                    <FileText className="w-3.5 h-3.5 text-amber-500" />
                    <div>
                      <div className="font-medium">
                        {showBulkBox ? "Tutup Form Paste" : "Paste Teks Sekaligus"}
                      </div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">1 baris = 1 item nama baku</div>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Button
                variant="outline"
                size="sm"
                disabled={syncExistingMutation.isPending || masterItems.length === 0}
                onClick={() => syncExistingMutation.mutate()}
                className="h-8 rounded-lg text-xs font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${syncExistingMutation.isPending ? "animate-spin" : ""}`}
                />
                <span className="hidden sm:inline">Cocokkan ({masterItems.length})</span>
              </Button>
              </div>
            </>
          )}

          {canEdit && (
            <Button
              size="sm"
              onClick={openAddDialog}
              className="h-8 rounded-lg text-xs font-semibold gap-1.5 bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900 ledger-press"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Item</span>
            </Button>
          )}
        </div>
      </div>

      {/* 2. Unified Asymmetric Metric Strip (Zero Nested Cards) */}
      {!isSimple && (
      <LedgerMetricStrip
        isLoading={isLoading && masterItems.length === 0}
        primary={{
          label: "Total Item Baku",
          value: `${bentoStats.total} Item`,
          subtext: `Tersebar di ${bentoStats.categoriesCount} kategori belanja`,
          active: filterRecipeStatus === "",
          onClick: () => setFilterRecipeStatus(""),
          segments:
            bentoStats.total > 0
              ? [
                  {
                    key: "configured",
                    label: "Terkonfigurasi",
                    value: bentoStats.configuredCount,
                    displayValue: `${bentoStats.configuredCount} (${bentoStats.configuredPct}%)`,
                    colorClass: "bg-emerald-600 dark:bg-emerald-400",
                  },
                  {
                    key: "unconfigured",
                    label: "Belum Diatur",
                    value: bentoStats.unconfiguredCount,
                    displayValue: `${bentoStats.unconfiguredCount}`,
                    colorClass: "bg-amber-500 dark:bg-amber-400",
                  },
                ]
              : undefined,
        }}
        supporting={[
          {
            key: "configured",
            label: "Resep Terkonfigurasi",
            value: `${bentoStats.configuredCount} Item`,
            valueClassName: "text-[var(--signal-cleared)]",
            subtext: `${bentoStats.configuredPct}% siap dihitung HPP resep`,
            active: filterRecipeStatus === "configured",
            accentTone: "cleared",
            onClick: () =>
              setFilterRecipeStatus((prev) =>
                prev === "configured" ? "" : "configured"
              ),
          },
          {
            key: "unconfigured",
            label: "Belum Diatur Resep",
            value: `${bentoStats.unconfiguredCount} Item`,
            valueClassName:
              bentoStats.unconfiguredCount > 0
                ? "text-[var(--signal-dp)]"
                : "text-[var(--ledger-ink)]",
            subtext: "Klik untuk filter item tanpa satuan resep",
            active: filterRecipeStatus === "unconfigured",
            accentTone: "dp",
            onClick: () =>
              setFilterRecipeStatus((prev) =>
                prev === "unconfigured" ? "" : "unconfigured"
              ),
          },
          {
            key: "active-tx",
            label: "Aktif di Transaksi",
            value: `${bentoStats.activeInTxCount} Item`,
            subtext: "Pernah tercatat pada struk belanja",
          },
        ]}
      />
      )}

      {/* Bulk Paste Box */}
      {!isSimple && canDelete && showBulkBox && (
        <Card className="border-blue-200 bg-blue-50/40 rounded-2xl shadow-xs">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-blue-600" />
                  Paste Daftar Nama Item Sekaligus (1 Baris = 1 Item)
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Format per baris:{" "}
                  <code className="bg-white px-1.5 py-0.5 rounded border text-slate-700">
                    Nama Baku | Kategori | Alias | Toko | Satuan Beli | Tipe (keduanya/paket/ecer) | Isi Paket | Satuan Ecer
                  </code>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-slate-600">Kategori Default:</span>
                <AdaptiveSelect
                  value={bulkCategory}
                  onValueChange={setBulkCategory}
                  options={categories}
                  className="w-44 h-8"
                  placeholder="Kategori..."
                  searchPlaceholder="Cari kategori..."
                />
              </div>
            </div>

            <textarea
              rows={6}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={
                "Contoh:\nSusu Carnation | Bahan Kue | carnation pouch, skm carnation | Toko Makmur | Box | keduanya | 6 pouch @ 2kg | Pouch\nTepung Terigu Cakra | Bahan Kue | cakra kembar, terigu cakra | Toko Roti | Sak | keduanya | 25 kg | Kg\nBox Kue 20x20 | Kemasan | dus 20x20, kotak kue 20 | Toko Plastik | Bal | paket | isi 100 pcs | Pcs"
              }
              className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />

            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowBulkBox(false)}
                className="rounded-xl text-xs"
              >
                Batal
              </Button>
              <Button
                size="sm"
                disabled={!bulkText.trim() || bulkMutation.isPending}
                onClick={() => bulkMutation.mutate()}
                className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold px-4"
              >
                {bulkMutation.isPending ? "Menyimpan..." : "Simpan Semua ke Katalog"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Dialog Simple Tambah / Edit Master Item */}
      <SimpleMasterItemDialog
        open={isSimple && (isAddDialogOpen || isEditDialogOpen)}
        onOpenChange={(open) => {
          if (!open) {
            setIsAddDialogOpen(false);
            setIsEditDialogOpen(false);
            setEditingItem(null);
          }
        }}
        editingItem={isEditDialogOpen ? editingItem : null}
        categories={categories}
        units={units}
        recipeUnitOptions={recipeUnitOptions}
        isSubmitting={addSimpleMutation.isPending || updateMutation.isPending}
        onSubmit={(payload) => {
          if (isEditDialogOpen && editingItem) {
            updateMutation.mutate({ id: editingItem.id, payload });
          } else {
            addSimpleMutation.mutate(payload);
          }
        }}
        onSwitchToFull={() => setViewMode("full")}
      />

      {/* Dialog Tambah Master Item (Zero Nested Card, Hairline Sections) */}
      <Dialog
        open={!isSimple && isAddDialogOpen}
        onOpenChange={(open) => {
          if (!open) addMasterCloseGuard.requestClose();
        }}
      >
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto rounded-xl p-6">
          <DialogHeader className="pb-3 border-b border-border/80">
            <DialogTitle className="text-base font-bold tracking-tight text-foreground">
              Tambah Master Item Baku
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Daftarkan item bahan baku atau kemasan baru untuk standardisasi transaksi &amp; resep menu.
            </DialogDescription>
          </DialogHeader>

          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!itemName.trim()) {
                toast.error("Nama Item Baku wajib diisi.");
                return;
              }
              const derived = buildItemUnitPayload(addPackagings, satuanResep);
              if (satuanResep.trim() && !(derived.konversi_resep && derived.konversi_resep > 0)) {
                toast.error("Isi ukuran kemasan agar konversi ke satuan resep terhitung.");
                return;
              }
              addMutation.mutate();
            }}
            className="space-y-4 pt-2"
          >
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground block">
                Nama Item Baku <span className="text-rose-500">*</span>
              </label>
              <Input
                placeholder="Contoh: Susu Carnation"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                className="h-9 text-xs"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Kategori
                </label>
                <AdaptiveSelect
                  value={category}
                  onValueChange={setCategory}
                  options={categories}
                  placeholder="Pilih kategori..."
                  searchPlaceholder="Cari kategori..."
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Supplier / Toko Default
                </label>
                <Input
                  placeholder="Opsional (mis. Ny. Liem)"
                  value={defaultSupplier}
                  onChange={(e) => setDefaultSupplier(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Satuan Resep (Terkecil)
                </label>
                <AdaptiveSelect
                  value={satuanResep}
                  onValueChange={setSatuanResep}
                  options={[
                    { value: "", label: "Pilih satuan resep (opsional)" },
                    ...recipeUnitOptions.map((u) => ({ value: u, label: u })),
                  ]}
                  creatable={true}
                  creatablePrefix="Satuan"
                  placeholder="Gram / ml / Pcs..."
                  searchPlaceholder="Cari satuan resep..."
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Alias Struk / AI (Opsional)
                </label>
                <Input
                  placeholder="Pisahkan koma: skm carnation, carnation 2kg"
                  value={aliases}
                  onChange={(e) => setAliases(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <PackagingVariantsEditor
              variants={addPackagings}
              onChange={setAddPackagings}
              baseUnit={satuanResep}
              onAutoSuggestBaseUnit={(unit) => setSatuanResep(unit)}
              units={units}
              perRetailUnits={perRetailUnitOptions}
            />

            <DialogFooter className="gap-2 pt-3 border-t border-border/70 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addMasterCloseGuard.requestClose}
                className="min-h-[44px] sm:min-h-[36px] px-4 text-xs"
              >
                Batal
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={addMutation.isPending || !itemName.trim()}
                className="h-9 px-5 text-xs font-semibold"
              >
                {addMutation.isPending ? "Menyimpan..." : "Simpan Item Baku"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog Edit Master Item (Zero Nested Card, Hairline Sections) */}
      <Dialog
        open={!isSimple && isEditDialogOpen}
        onOpenChange={(open) => {
          if (!open) editMasterCloseGuard.requestClose();
        }}
      >
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto rounded-xl p-6">
          <DialogHeader className="pb-3 border-b border-border/80">
            <DialogTitle className="text-base font-bold tracking-tight text-foreground">
              Edit Master Item Baku
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Perbarui rincian, satuan beli/ecer, konversi resep, dan supplier item baku.
            </DialogDescription>
          </DialogHeader>

          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!editingItem || !editForm.item_name.trim()) {
                toast.error("Nama Item Baku wajib diisi.");
                return;
              }
              const derived = buildItemUnitPayload(editPackagings, editForm.satuan_resep);
              if (editForm.satuan_resep.trim() && !(derived.konversi_resep && derived.konversi_resep > 0)) {
                toast.error("Isi ukuran kemasan agar konversi ke satuan resep terhitung.");
                return;
              }
              if (
                !editHasLatestPrice &&
                editEstimatedPriceRaw !== "" &&
                (!Number.isFinite(editParsedEstimatedPrice) || editParsedEstimatedPrice < 0)
              ) {
                toast.error("Harga perkiraan harus berupa angka valid (0 atau lebih).");
                return;
              }
              updateMutation.mutate({
                id: editingItem.id,
                payload: {
                  item_name: editForm.item_name,
                  category: editForm.category,
                  aliases: editForm.aliases,
                  default_supplier: editForm.default_supplier.trim() || "-",
                  satuan_beli: derived.satuan_beli,
                  satuan_ecer: derived.satuan_ecer,
                  tipe_satuan: derived.tipe_satuan,
                  isi_paket: derived.isi_paket,
                  satuan_resep: derived.satuan_resep,
                  konversi_resep: derived.konversi_resep,
                  ...(!editHasLatestPrice
                    ? {
                        estimated_price:
                          editEstimatedPriceRaw !== "" && editParsedEstimatedPrice > 0
                            ? editParsedEstimatedPrice
                            : null,
                      }
                    : {}),
                  packagings: derived.packagings,
                },
              });
            }}
            className="space-y-4 pt-2"
          >
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground block">
                Nama Item Baku <span className="text-rose-500">*</span>
              </label>
              <Input
                placeholder="Contoh: Susu Carnation"
                value={editForm.item_name}
                onChange={(e) => setEditForm({ ...editForm, item_name: e.target.value })}
                className="h-9 text-xs"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Kategori
                </label>
                <AdaptiveSelect
                  value={editForm.category}
                  onValueChange={(val) => setEditForm({ ...editForm, category: val })}
                  options={categories}
                  placeholder="Pilih kategori..."
                  searchPlaceholder="Cari kategori..."
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Supplier / Toko Default
                </label>
                <Input
                  placeholder="Opsional (mis. Ny. Liem)"
                  value={editForm.default_supplier}
                  onChange={(e) => setEditForm({ ...editForm, default_supplier: e.target.value })}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Satuan Resep (Terkecil)
                </label>
                <AdaptiveSelect
                  value={editForm.satuan_resep}
                  onValueChange={(val) =>
                    setEditForm({ ...editForm, satuan_resep: val })
                  }
                  options={[
                    { value: "", label: "Belum diatur" },
                    ...recipeUnitOptions.map((u) => ({ value: u, label: u })),
                  ]}
                  creatable={true}
                  creatablePrefix="Satuan"
                  placeholder="Gram / ml / Pcs..."
                  searchPlaceholder="Cari satuan resep..."
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground block">
                  Alias Struk / AI (Opsional)
                </label>
                <Input
                  placeholder="Pisahkan koma: alias1, alias2"
                  value={editForm.aliases}
                  onChange={(e) => setEditForm({ ...editForm, aliases: e.target.value })}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <PackagingVariantsEditor
              variants={editPackagings}
              onChange={setEditPackagings}
              baseUnit={editForm.satuan_resep}
              onAutoSuggestBaseUnit={(unit) =>
                setEditForm((prev) =>
                  prev.satuan_resep.trim() ? prev : { ...prev, satuan_resep: unit }
                )
              }
              units={units}
              perRetailUnits={perRetailUnitOptions}
            />

            {/* Ringkasan Harga Terakhir & Harga per Resep */}
            {editingItem && (
              <div className="pt-3 border-t border-border/70 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-foreground">
                    Harga Terakhir &amp; Harga per Resep
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {editHasLatestPrice
                      ? `Dari transaksi belanja${
                          editingItem.last_price_date
                            ? ` (${formatDateId(editingItem.last_price_date)})`
                            : ""
                        }`
                      : "Belum ada transaksi belanja"}
                  </span>
                </div>

                <div className="rounded-lg border border-border/80 bg-muted/25 p-3 grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                  {editHasLatestPrice ? (
                    <div className="space-y-0.5 min-w-0">
                      <span className="text-[11px] font-medium text-muted-foreground block">
                        Harga Terakhir (per {editActivePurchaseUnit})
                      </span>
                      <div className="text-sm font-semibold text-foreground tabular-nums">
                        {formatRupiah(editingItem.last_unit_price)}
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {editingItem.tx_count > 0
                          ? `${editingItem.tx_count} transaksi tercatat`
                          : "Dari riwayat belanja"}
                        {editingItem.last_supplier && editingItem.last_supplier !== "-"
                          ? `, ${editingItem.last_supplier}`
                          : ""}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1 min-w-0">
                      <label
                        htmlFor="edit-master-estimated-price"
                        className="text-[11px] font-medium text-muted-foreground block"
                      >
                        Harga Perkiraan (per {editActivePurchaseUnit})
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">
                          Rp
                        </span>
                        <Input
                          id="edit-master-estimated-price"
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step="any"
                          placeholder="Contoh: 45000"
                          value={editForm.estimated_price}
                          onChange={(e) =>
                            setEditForm({
                              ...editForm,
                              estimated_price: e.target.value,
                            })
                          }
                          className="h-9 pl-8 text-xs tabular-nums bg-background"
                        />
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Dipakai sementara sebelum ada harga terbaru dari belanja.
                      </p>
                    </div>
                  )}

                  <div className="space-y-0.5 min-w-0">
                    <span className="text-[11px] font-medium text-muted-foreground block">
                      Harga per Resep
                      {editActiveRecipeUnit ? ` (per ${editActiveRecipeUnit})` : ""}
                    </span>
                    {editLiveRecipeUnitPrice !== null && editActiveRecipeUnit ? (
                      <>
                        <div className="text-sm font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {editHasLatestPrice ? "" : "~"}
                          {formatUnitRupiah(editLiveRecipeUnitPrice)} / {editActiveRecipeUnit}
                        </div>
                        <p className="text-[11px] text-muted-foreground tabular-nums">
                          {editHasLatestPrice
                            ? editConversionUnchanged &&
                              editingItem.recipe_unit_price &&
                              editingItem.recipe_unit_price > 0
                              ? `Dari konversi 1 ${editActivePurchaseUnit} = ${formatConversionQty(editActiveKonversi)} ${editActiveRecipeUnit}`
                              : `Hitung ulang: ${formatRupiah(editingItem.last_unit_price)} ÷ ${formatConversionQty(editActiveKonversi)} ${editActiveRecipeUnit}`
                            : `Estimasi: ${formatRupiah(editParsedEstimatedPrice)} ÷ ${formatConversionQty(editActiveKonversi)} ${editActiveRecipeUnit}`}
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-medium text-muted-foreground">-</div>
                        <p className="text-[11px] text-muted-foreground">
                          {!editActiveRecipeUnit || !(editActiveKonversi > 0)
                            ? "Atur satuan resep & isi kemasan di atas untuk menghitung otomatis."
                            : "Isi harga perkiraan untuk melihat estimasi per satuan resep."}
                        </p>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}

            <DialogFooter className="gap-2 pt-3 border-t border-border/70 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={editMasterCloseGuard.requestClose}
                className="min-h-[44px] sm:min-h-[36px] px-4 text-xs"
              >
                Batal
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={updateMutation.isPending || !editForm.item_name.trim()}
                className="h-9 px-5 text-xs font-semibold"
              >
                {updateMutation.isPending ? "Menyimpan..." : "Simpan Perubahan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Filter & DataTable List */}
      <DataTable
        table={masterTable}
        recordCount={filteredItems.length}
        isLoading={isLoading}
        searchQuery={search}
        containerClassName="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none overflow-hidden"
        headerClassName="p-0"
        footerClassName="border-t border-[color:var(--ledger-hairline)] px-3.5 py-2 ledger-recessed-subtle"
        emptyMessage={
          <LedgerStateBlock
            variant="empty"
            icon={<PackageCheck className="w-7 h-7" />}
            title="Tidak Ada Item yang Cocok"
            description={
              Boolean(effectiveSearch || filterCat || filterRecipeStatus || filterTipeSatuan)
                ? "Tidak ada item master yang sesuai dengan kriteria filter atau pencarian saat ini."
                : "Belum ada item bahan baku yang terdaftar di katalog master."
            }
            actions={
              <>
                {Boolean(effectiveSearch || filterCat || filterRecipeStatus || filterTipeSatuan) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearch("");
                      setFilterCat("");
                      setFilterRecipeStatus("");
                      setFilterTipeSatuan("");
                    }}
                    className="rounded-lg text-xs h-8"
                  >
                    Reset Filter
                  </Button>
                )}
                {canEdit && (
                  <Button
                    size="sm"
                    onClick={openAddDialog}
                    className="bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:text-slate-900 rounded-lg text-xs h-8 font-semibold gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Tambah Item Baru
                  </Button>
                )}
              </>
            }
          />
        }
        header={
          <>
            <div className="p-2.5 sm:px-3.5 sm:py-2.5 border-b border-[color:var(--ledger-hairline)] space-y-2 lg:space-y-0 lg:flex lg:items-center lg:justify-between lg:gap-2.5">
              <div className="flex items-center gap-1.5 flex-1 lg:max-w-md min-w-0">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ledger-muted)]" />
                  <Input
                    placeholder="Cari nama item atau alias..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-8 h-10 sm:h-9 text-xs rounded-lg bg-[var(--ledger-canvas)] sm:bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setMobileFiltersOpen((v) => !v)}
                  aria-expanded={mobileFiltersOpen}
                  className={cn(
                    "sm:hidden ledger-press min-h-[40px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0",
                    mobileFiltersOpen || filterCat || filterRecipeStatus || filterTipeSatuan
                      ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                      : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                  )}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Filter</span>
                </button>
              </div>
              <SearchMinCharHint query={search} />
              <div
                className={cn(
                  "flex-wrap items-center gap-2",
                  mobileFiltersOpen ? "flex" : "hidden sm:flex"
                )}
              >
                {!isSimple && (
                  <Filters
                    variant="advanced"
                    advancedMode="popover"
                    advancedAlign="end"
                    reorderable
                    fields={masterFilterFields}
                    query={masterFilterQuery}
                    onQueryChange={handleMasterQueryChange}
                    className="[--filter-field-width:9rem] [--filter-operator-width:6.5rem] [--filter-value-width:11rem]"
                  />
                )}
                <AdaptiveSelect
                  value={filterCat}
                  onValueChange={setFilterCat}
                  aria-label="Filter kategori master item"
                  placeholder={`Semua Kategori (${masterItems.length})`}
                  searchPlaceholder="Cari kategori..."
                  className="w-44 text-xs"
                  options={[
                    { value: "", label: `Semua Kategori (${masterItems.length})` },
                    ...categories.map((c) => ({ value: c, label: c })),
                  ]}
                />
                <AdaptiveSelect
                  value={filterRecipeStatus}
                  onValueChange={(val) =>
                    setFilterRecipeStatus(
                      val as "" | "configured" | "unconfigured"
                    )
                  }
                  aria-label="Filter status satuan resep"
                  placeholder="Semua Satuan Resep"
                  className="w-44 text-xs"
                  options={[
                    { value: "", label: "Semua Satuan Resep" },
                    { value: "configured", label: "Resep: Sudah Diatur" },
                    { value: "unconfigured", label: "Resep: Belum Diatur" },
                  ]}
                />
                {!isSimple && (
                  <AdaptiveSelect
                    value={filterTipeSatuan}
                    onValueChange={(val) =>
                      setFilterTipeSatuan(
                        val as "" | "keduanya" | "paket" | "ecer"
                      )
                    }
                    aria-label="Filter tipe satuan master item"
                    placeholder="Semua Tipe Satuan"
                    className="w-40 text-xs"
                    options={[
                      { value: "", label: "Semua Tipe Satuan" },
                      { value: "keduanya", label: "Paket & Ecer" },
                      { value: "paket", label: "Hanya Paket" },
                      { value: "ecer", label: "Hanya Ecer" },
                    ]}
                  />
                )}
              </div>
            </div>

          {/* Active Filter Chips / Pills */}
          {(Boolean(effectiveSearch) || Boolean(filterCat) || Boolean(filterRecipeStatus) || Boolean(filterTipeSatuan)) && (
            <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 flex items-center gap-2 flex-wrap text-xs">
              <span className="text-[11px] font-medium text-slate-500">Filter Aktif:</span>
              {effectiveSearch && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 font-medium">
                  <span>Cari: "{effectiveSearch}"</span>
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="hover:text-blue-900 rounded-full p-0.5"
                    title="Hapus pencarian"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {filterCat && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 font-medium">
                  <span>Kategori: {filterCat}</span>
                  <button
                    type="button"
                    onClick={() => setFilterCat("")}
                    className="hover:text-slate-900 rounded-full p-0.5"
                    title="Hapus filter kategori"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {filterRecipeStatus && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 font-medium">
                  <span>
                    Resep: {filterRecipeStatus === "configured" ? "Sudah Diatur" : "Belum Diatur"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFilterRecipeStatus("")}
                    className="hover:text-slate-900 rounded-full p-0.5"
                    title="Hapus filter resep"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              {filterTipeSatuan && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 font-medium">
                  <span>
                    Tipe:{" "}
                    {filterTipeSatuan === "keduanya"
                      ? "Paket & Ecer"
                      : filterTipeSatuan === "paket"
                      ? "Paket"
                      : "Ecer"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFilterTipeSatuan("")}
                    className="hover:text-slate-900 rounded-full p-0.5"
                    title="Hapus filter tipe satuan"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearch("");
                  setFilterCat("");
                  setFilterRecipeStatus("");
                  setFilterTipeSatuan("");
                }}
                className="h-6 text-[11px] text-slate-500 hover:text-rose-600 px-2 py-0 ml-1"
              >
                Reset Semua Filter
              </Button>
            </div>
          )}

          {/* Selected Items Merge Action Bar */}
          {!isSimple && selectedIds.length > 0 && (
            <div className="bg-blue-50/80 dark:bg-blue-950/40 border-b border-blue-100 dark:border-blue-900 px-4 py-2.5 flex items-center justify-between gap-3 text-xs animate-in fade-in">
              <div className="flex items-center gap-2 text-blue-900 dark:text-blue-200 font-medium">
                <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>
                  <strong>{selectedIds.length}</strong> item dipilih
                  {selectedIds.length < 2 && (
                    <span className="text-slate-500 font-normal ml-1">
                      (Pilih minimal 2 item untuk digabungkan)
                    </span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  disabled={selectedIds.length < 2}
                  onClick={() => {
                    const selectedItems = masterItems.filter((m) =>
                      selectedIds.includes(m.id)
                    );
                    openMergeDialogForItems(selectedItems);
                  }}
                  className="h-8 rounded-xl text-xs font-semibold gap-1.5 bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  Gabungkan ({selectedIds.length}) Jadi 1 Item
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedIds([])}
                  className="h-8 rounded-xl text-xs text-slate-600 hover:text-slate-900"
                >
                  Batal
                </Button>
              </div>
            </div>
          )}
          </>
        }
        renderMobileRow={(item) => {
          const hasRecipe = Boolean(
            item.satuan_resep && item.konversi_resep && item.konversi_resep > 0
          );
          const displayPrice =
            item.last_unit_price > 0
              ? formatRupiah(item.last_unit_price)
              : item.estimated_price && item.estimated_price > 0
              ? `~${formatRupiah(item.estimated_price)}`
              : "-";

          return (
            <div className="p-3 space-y-2">
              <div className="flex items-start justify-between gap-2.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {onInspectItemPrice ? (
                      <button
                        type="button"
                        onClick={() => onInspectItemPrice(item.item_name, item.id)}
                        className="font-bold text-sm text-[var(--ledger-ink)] text-left hover:underline"
                      >
                        {item.item_name}
                      </button>
                    ) : (
                      <span className="font-bold text-sm text-[var(--ledger-ink)]">
                        {item.item_name}
                      </span>
                    )}
                    {!hasRecipe && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-[var(--signal-dp-soft)] text-[var(--signal-dp)]">
                        Resep belum diatur
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--ledger-muted)] flex items-center gap-1.5 flex-wrap">
                    <span>{item.category}</span>
                    <span>·</span>
                    <span>Beli: {item.satuan_beli || "Pcs"}</span>
                    {hasRecipe && (
                      <>
                        <span>·</span>
                        <span className="text-[var(--signal-cleared)] font-medium tabular-nums">
                          1 {item.satuan_beli || "Pcs"} = {item.konversi_resep} {item.satuan_resep}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="text-sm font-bold text-[var(--ledger-ink)] tabular-nums">
                    {displayPrice}
                  </div>
                  <div className="text-[10.5px] text-[var(--ledger-muted)] truncate max-w-[120px]">
                    {item.last_supplier || item.default_supplier || "-"}
                  </div>
                </div>
              </div>

              {(canEdit || canDelete || onInspectItemPrice) && (
                <div className="flex items-center justify-end gap-1.5 pt-0.5">
                  {onInspectItemPrice && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onInspectItemPrice(item.item_name, item.id)}
                      className="h-8 px-2.5 text-xs rounded-lg gap-1 border-[color:var(--ledger-hairline)]"
                    >
                      <LineChart className="w-3.5 h-3.5" />
                      <span>Harga</span>
                    </Button>
                  )}
                  {canEdit && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => startEdit(item)}
                      className="h-8 px-2.5 text-xs rounded-lg gap-1 border-[color:var(--ledger-hairline)]"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={`Hapus ${item.item_name}`}
                      onClick={() => deleteMutation.mutate(item.id)}
                      className="h-8 w-8 rounded-lg border-[color:var(--ledger-hairline)] text-[var(--signal-unpaid)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        }}
      />

      {/* Floating Action Bar ketika item dipilih (naik di atas MobileBottomNav pada layar mobile) */}
      {!isSimple && selectedIds.length >= 2 && (
        <div className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] md:bottom-6 left-1/2 -translate-x-1/2 z-40 bg-slate-900/95 backdrop-blur-md text-white px-4 py-2.5 rounded-2xl shadow-xl flex items-center gap-3 border border-slate-700/80 max-w-[calc(100vw-1.5rem)] animate-in fade-in slide-in-from-bottom-4">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-blue-400" />
            <span className="text-xs font-semibold">
              <strong>{selectedIds.length} item</strong> dipilih
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={() => {
                const selectedItems = masterItems.filter((m) =>
                  selectedIds.includes(m.id)
                );
                openMergeDialogForItems(selectedItems);
              }}
              className="rounded-xl text-xs font-semibold gap-1.5 bg-blue-600 hover:bg-blue-500 text-white shadow-sm"
            >
              <GitMerge className="w-3.5 h-3.5" />
              Gabungkan Jadi 1 Item
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSelectedIds([])}
              className="rounded-xl text-xs text-slate-300 hover:text-white hover:bg-slate-800"
            >
              Batal
            </Button>
          </div>
        </div>
      )}

      {/* Dialog Audit Duplikat Item Master */}
      <Dialog open={showAuditModal} onOpenChange={setShowAuditModal}>
        <DialogContent className="max-w-4xl max-h-[88vh] flex flex-col p-0 overflow-hidden rounded-2xl">
          <DialogHeader className="p-6 pb-4 border-b border-slate-100 bg-slate-50/50">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 flex items-center justify-center text-amber-700">
                  <SearchCheck className="w-5 h-5" />
                </div>
                <div>
                  <DialogTitle className="text-base font-bold text-slate-900">
                    Audit Duplikat Katalog Item Baku
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-500 mt-0.5">
                    Deteksi otomatis item yang sama namun berbeda awalan/akhiran akibat input scan AI atau variasi penulisan.
                  </DialogDescription>
                </div>
              </div>
            </div>

            {/* Sub-toolbar controls */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200/60">
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
                <span className="font-medium">Tingkat Kemiripan:</span>
                <AdaptiveSelect
                  value={String(auditMinScore)}
                  onValueChange={(val) => setAuditMinScore(parseFloat(val))}
                  aria-label="Tingkat kemiripan audit duplikat"
                  className="w-56 h-8 text-xs"
                  options={[
                    { value: "0.9", label: "Sangat Ketat (90% kemiripan)" },
                    { value: "0.8", label: "Ketat (80% kemiripan)" },
                    { value: "0.7", label: "Normal (70% kemiripan - Rekomendasi)" },
                    { value: "0.6", label: "Sensitif / Luas (60% kemiripan)" },
                  ]}
                />
              </div>

              <div className="flex items-center gap-2">
                {auditPairs.length > 0 && (
                  <Button
                    size="sm"
                    variant="default"
                    onClick={handleBatchMergeAllSuggested}
                    disabled={batchMergeMutation.isPending}
                    className="h-8 rounded-lg text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-xs"
                    title="Gabungkan semua rekomendasi item duplikat sekaligus secara asinkron di antrean latar belakang"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                    {batchMergeMutation.isPending
                      ? "Mendaftarkan..."
                      : `Gabungkan Semua (${auditPairs.length} Pasang) di Antrean`}
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => refetchAudit()}
                  disabled={isAuditing}
                  className="h-8 rounded-lg text-xs gap-1.5"
                >
                  <RefreshCw className={`w-3 h-3 ${isAuditing ? "animate-spin" : ""}`} />
                  Pindai Ulang
                </Button>
                <Badge variant="secondary" className="text-xs py-1 px-2.5 font-semibold">
                  {auditPairs.length} Potensi Duplikat
                </Badge>
              </div>
            </div>
          </DialogHeader>

          {/* Dialog Body - Scrollable */}
          <div className="p-6 overflow-y-auto space-y-4 flex-1 bg-slate-50/30">
            {isAuditing ? (
              <div className="py-16 text-center space-y-3">
                <RefreshCw className="w-7 h-7 text-blue-600 animate-spin mx-auto" />
                <p className="text-sm font-semibold text-slate-800">
                  Sedang menganalisis katalog item baku...
                </p>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Mencocokkan kemiripan teks, susunan kata, awalan/akhiran, dan riwayat transaksi...
                </p>
              </div>
            ) : auditPairs.length === 0 ? (
              <div className="py-16 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <h4 className="text-sm font-bold text-slate-800">
                  Katalog Rapi! Tidak Ada Duplikat
                </h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Tidak ditemukan item ganda atau variasi awalan/akhiran yang mencurigakan pada tingkat sensitivitas saat ini.
                </p>
              </div>
            ) : (
              auditPairs.map((pair) => {
                const isItemAPrimary = pair.suggested_primary_id === pair.item_a.id;
                return (
                  <div
                    key={`${pair.item_a.id}-${pair.item_b.id}`}
                    className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs space-y-3 hover:border-slate-300 transition-colors"
                  >
                    {/* Header info */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                      <div className="flex items-center gap-2">
                        <Badge
                          variant="outline"
                          className="text-[11px] font-medium bg-amber-50 text-amber-800 border-amber-200"
                        >
                          {pair.reason}
                        </Badge>
                      </div>
                      <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold">
                        {Math.round(pair.similarity_score * 100)}% Kemiripan
                      </Badge>
                    </div>

                    {/* Comparison 2 Items */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {/* Item A */}
                      <div
                        className={`p-3 rounded-xl border transition-all text-xs space-y-1.5 ${
                          isItemAPrimary
                            ? "border-blue-300 bg-blue-50/20 shadow-xs"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-900 text-sm">
                            {pair.item_a.item_name}
                          </span>
                          {isItemAPrimary && (
                            <Badge className="bg-blue-600 text-white text-[10px] font-medium">
                              ⭐ Disarankan Utama
                            </Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <Badge variant="outline" className="text-[10px]">
                            {pair.item_a.category}
                          </Badge>
                          <span className="text-slate-400">•</span>
                          <span className="text-slate-600">
                            Satuan: <strong>{pair.item_a.satuan_beli || "Pcs"}</strong>
                          </span>
                          <span className="text-slate-400">•</span>
                          <span className="text-slate-600">
                            Toko: <strong>{pair.item_a.default_supplier || "-"}</strong>
                          </span>
                        </div>
                        <div className="flex items-center justify-between pt-1 border-t border-slate-100 mt-2">
                          <span className="text-slate-500">
                            Riwayat:{" "}
                            <strong className="text-slate-800">{pair.item_a.tx_count}x transaksi</strong>
                          </span>
                          <span className="font-bold text-emerald-700 tabular-nums">
                            {pair.item_a.last_unit_price > 0
                              ? formatRupiah(pair.item_a.last_unit_price)
                              : "-"}
                          </span>
                        </div>
                      </div>

                      {/* Item B */}
                      <div
                        className={`p-3 rounded-xl border transition-all text-xs space-y-1.5 ${
                          !isItemAPrimary
                            ? "border-blue-300 bg-blue-50/20 shadow-xs"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-900 text-sm">
                            {pair.item_b.item_name}
                          </span>
                          {!isItemAPrimary && (
                            <Badge className="bg-blue-600 text-white text-[10px] font-medium">
                              ⭐ Disarankan Utama
                            </Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <Badge variant="outline" className="text-[10px]">
                            {pair.item_b.category}
                          </Badge>
                          <span className="text-slate-400">•</span>
                          <span className="text-slate-600">
                            Satuan: <strong>{pair.item_b.satuan_beli || "Pcs"}</strong>
                          </span>
                          <span className="text-slate-400">•</span>
                          <span className="text-slate-600">
                            Toko: <strong>{pair.item_b.default_supplier || "-"}</strong>
                          </span>
                        </div>
                        <div className="flex items-center justify-between pt-1 border-t border-slate-100 mt-2">
                          <span className="text-slate-500">
                            Riwayat:{" "}
                            <strong className="text-slate-800">{pair.item_b.tx_count}x transaksi</strong>
                          </span>
                          <span className="font-bold text-emerald-700 tabular-nums">
                            {pair.item_b.last_unit_price > 0
                              ? formatRupiah(pair.item_b.last_unit_price)
                              : "-"}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => ignorePair(pair.item_a.id, pair.item_b.id)}
                        className="text-slate-400 hover:text-slate-700 text-xs h-8"
                      >
                        Abaikan
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          openMergeDialogForItems(
                            [pair.item_a, pair.item_b],
                            pair.suggested_primary_id
                          )
                        }
                        className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold gap-1.5 h-8 rounded-xl shadow-xs"
                      >
                        <GitMerge className="w-3.5 h-3.5" />
                        Gabungkan Jadi 1 Item
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <DialogFooter className="p-4 border-t border-slate-100 bg-slate-50/50 flex justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowAuditModal(false)}
              className="rounded-xl text-xs"
            >
              Tutup
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog Konfirmasi & Eksekusi Merge Item */}
      <Dialog open={mergeDialogOpen} onOpenChange={setMergeDialogOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] flex flex-col p-6 overflow-y-auto rounded-2xl">
          <DialogHeader className="space-y-1">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600">
                <GitMerge className="w-4 h-4" />
              </div>
              <DialogTitle className="text-base font-bold text-slate-900">
                Gabungkan Item Baku
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-slate-500">
              Pilih satu item baku utama yang dipertahankan. Item lainnya akan dilebur, riwayat transaksi dialihkan, dan namanya dicatat ke kata kunci alias.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 my-2 text-xs">
            {/* Step 1: Pilih Item Utama */}
            <div className="space-y-2">
              <label className="font-semibold text-slate-700 block">
                1. Pilih Item Utama yang Dipertahankan:
              </label>
              <div className="space-y-2">
                {mergeItemsList.map((item) => {
                  const isSelected = targetItemId === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => handleSelectPrimaryTarget(item)}
                      className={`p-3 rounded-xl border cursor-pointer transition-all flex items-start gap-3 ${
                        isSelected
                          ? "border-blue-500 bg-blue-50/30 ring-1 ring-blue-500"
                          : "border-slate-200 hover:border-slate-300 bg-white"
                      }`}
                    >
                      <input
                        type="radio"
                        name="primary_item"
                        checked={isSelected}
                        onChange={() => handleSelectPrimaryTarget(item)}
                        className="mt-0.5 text-blue-600 focus:ring-blue-500 cursor-pointer"
                      />
                      <div className="flex-1 space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">{item.item_name}</span>
                          <Badge variant="outline" className="text-[10px]">
                            {item.category}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-3 text-slate-500 text-[11px]">
                          <span>Toko: <strong>{item.default_supplier || "-"}</strong></span>
                          <span>Satuan: <strong>{item.satuan_beli || "Pcs"}</strong></span>
                          <span>Transaksi: <strong className="text-blue-700">{item.tx_count}x</strong></span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Step 2: Sesuaikan Nama Baku & Kategori Hasil Gabungan */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <label className="font-semibold text-slate-700 block">
                2. Sesuaikan Data Akhir Hasil Gabungan:
              </label>

              <div>
                <label className="text-[11px] font-medium text-slate-600 block mb-1">
                  Nama Baku Akhir *
                </label>
                <Input
                  value={customMergeName}
                  onChange={(e) => setCustomMergeName(e.target.value)}
                  className="h-9 text-xs rounded-xl"
                  placeholder="Nama baku yang akan digunakan di semua transaksi"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">
                    Kategori
                  </label>
                  <AdaptiveSelect
                    value={customMergeCategory}
                    onValueChange={setCustomMergeCategory}
                    options={categories}
                    placeholder="Pilih kategori..."
                    searchPlaceholder="Cari kategori..."
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">
                    Toko Default
                  </label>
                  <Input
                    value={customMergeSupplier}
                    onChange={(e) => setCustomMergeSupplier(e.target.value)}
                    className="h-9 text-xs rounded-xl"
                    placeholder="Nama toko"
                  />
                </div>
              </div>
            </div>

            {/* Pratinjau varian kemasan hasil gabungan */}
            {(() => {
              const preview = buildMergedPackagingPreview(mergeItemsList, targetItemId);
              if (preview.rows.length === 0 && !preview.incompatibleReason) return null;
              return (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <label className="font-semibold text-slate-700 block">
                    3. Varian Kemasan Hasil Gabungan ({preview.rows.length}):
                  </label>
                  {preview.incompatibleReason && (
                    <div
                      role="alert"
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800"
                    >
                      {preview.incompatibleReason} Samakan satuan resep kedua item lebih dulu.
                    </div>
                  )}
                  <ul className="space-y-1.5">
                    {preview.rows.map((row) => (
                      <li
                        key={row.key}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-semibold text-slate-800 tabular-nums">
                            {row.formula}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            dari: {row.sourceName}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {row.isDuplicate && (
                            <Badge variant="outline" className="text-[10px]">
                              identik, disatukan
                            </Badge>
                          )}
                          {row.isDefault && (
                            <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-800">
                              default
                            </Badge>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}

            {/* Step 4: Opsi Gabung & Alias */}
            <div className="space-y-2 pt-2 border-t border-slate-100 bg-slate-50/70 p-3 rounded-xl border border-slate-200/60">
              <span className="font-semibold text-slate-800 block text-[11px]">
                Opsi Sinkronisasi & Otomasi AI:
              </span>
              <label className="flex items-start gap-2 cursor-pointer text-[11px] text-slate-700">
                <input
                  type="checkbox"
                  checked={mergeAliasesOption}
                  onChange={(e) => setMergeAliasesOption(e.target.checked)}
                  className="mt-0.5 rounded text-blue-600 focus:ring-blue-500"
                />
                <span>
                  <strong>Tambahkan nama item lain ke Kata Kunci / Alias Struk</strong>
                  <br />
                  <span className="text-slate-500 text-[10px]">
                    Scan AI di masa depan yang membaca variasi nama ini akan otomatis disamakan ke item baku utama ini.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer text-[11px] text-slate-700">
                <input
                  type="checkbox"
                  checked={updateExpensesOption}
                  onChange={(e) => setUpdateExpensesOption(e.target.checked)}
                  className="mt-0.5 rounded text-blue-600 focus:ring-blue-500"
                />
                <span>
                  <strong>Alihkan semua riwayat transaksi ke item utama ini</strong>
                  <br />
                  <span className="text-slate-500 text-[10px]">
                    Nama asli di nota belanja fisik tetap tersimpan aman di kolom Catatan/Keterangan.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer text-[11px] text-slate-700 pt-1 border-t border-slate-200/50">
                <input
                  type="checkbox"
                  checked={runMergeInBackground}
                  onChange={(e) => setRunMergeInBackground(e.target.checked)}
                  className="mt-0.5 rounded text-blue-600 focus:ring-blue-500"
                />
                <span>
                  <strong>Jalankan di antrean latar belakang (Background Action)</strong>
                  <br />
                  <span className="text-slate-500 text-[10px]">
                    Proses penggabungan berjalan secara asinkron tanpa menunggu di browser, ideal jika transaksi sangat banyak.
                  </span>
                </span>
              </label>
            </div>
          </div>

          <DialogFooter className="gap-2 pt-2 border-t border-slate-100 flex justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMergeDialogOpen(false)}
              className="rounded-xl text-xs"
            >
              Batal
            </Button>
            <Button
              size="sm"
              disabled={
                mergeMutation.isPending ||
                !customMergeName.trim() ||
                Boolean(buildMergedPackagingPreview(mergeItemsList, targetItemId).incompatibleReason)
              }
              onClick={handleExecuteMerge}
              className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold gap-1.5 px-4"
            >
              <GitMerge className="w-3.5 h-3.5" />
              {mergeMutation.isPending ? "Menggabungkan..." : "Ya, Gabungkan Sekarang"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BulkRowImportDialog<BulkMasterItemRow>
        isOpen={isBulkFormOpen}
        onClose={() => setIsBulkFormOpen(false)}
        title="Tambah Master Item Masal (Form Tabel)"
        description="Input banyak item bahan baku/kemasan sekaligus atau tempel (paste) baris data langsung dari Excel/Google Sheets."
        columns={masterItemBulkColumns}
        createEmptyRow={createEmptyMasterItemRow}
        requiredKey="item_name"
        showUpdateExistingToggle={true}
        isSubmitting={bulkFormMutation.isPending}
        submitLabel="Simpan Semua Item"
        onSubmit={async (rows, updateExisting) => {
          await bulkFormMutation.mutateAsync({ rows, updateExisting });
        }}
      />

      <CsvTemplateImportDialog
        isOpen={isCsvImportOpen}
        onClose={() => setIsCsvImportOpen(false)}
        title="Import Master Item via Template CSV"
        description="Unduh template CSV resmi untuk Katalog Master Item, isi data item & satuan, lalu unggah kembali ke sistem."
        templateColumns={[
          "Nama Item",
          "Kategori",
          "Satuan Beli",
          "Tipe Satuan (paket/ecer/keduanya)",
          "Isi Paket",
          "Satuan Ecer",
          "Satuan Resep",
          "Konversi Resep",
          "Supplier Default",
          "Alias",
        ]}
        showUpdateExistingToggle={true}
        isImporting={csvImportMutation.isPending}
        onDownloadTemplate={downloadMasterItemCsvTemplate}
        onImportCsv={async (file, updateExisting) => {
          await csvImportMutation.mutateAsync({ file, updateExisting });
        }}
      />

      <DirtyCloseConfirmDialog
        open={addMasterCloseGuard.confirmOpen}
        onOpenChange={addMasterCloseGuard.setConfirmOpen}
        onConfirmDiscard={addMasterCloseGuard.confirmDiscard}
        onCancel={addMasterCloseGuard.cancelDiscard}
      />

      <DirtyCloseConfirmDialog
        open={editMasterCloseGuard.confirmOpen}
        onOpenChange={editMasterCloseGuard.setConfirmOpen}
        onConfirmDiscard={editMasterCloseGuard.confirmDiscard}
        onCancel={editMasterCloseGuard.cancelDiscard}
      />
    </div>
  );
};
