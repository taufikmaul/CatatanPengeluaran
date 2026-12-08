import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createProductionBatch,
  deleteProductionEntry,
  getProductionCatalog,
  getProductionEntries,
  getProductionYesterdayPattern,
  parseProductionText,
  updateProductionEntry,
} from "@/lib/api";
import type {
  ParsedProductionItem,
  ProductionCatalogItem,
  ProductionEntry,
  ProductionEntryInput,
  ProductionParseTextResponse,
  ProductionStreamType,
} from "@/types";
import {
  CAKE_BASE_FLAVORS,
  REJECT_REASONS,
  STREAM_OPTIONS,
  classifyCatalogStream,
  extractBaseFlavorFromItem,
  formatQty,
  getStreamLabel,
  getTodayIsoLocal,
} from "./productionUtils";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronUp,
  ClipboardCopy,
  Edit3,
  Loader2,
  Minus,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";

interface DraftQueueItem {
  key: string;
  stream_type: ProductionStreamType;
  menu_product_id?: number | null;
  product_name_snapshot: string;
  category_snapshot?: string | null;
  flavor?: string | null;
  size_label?: string | null;
  qty_good: number;
  qty_reject: number;
  reject_reason?: string | null;
  notes?: string | null;
}

interface ProductionInputViewProps {
  canEditPastDates: boolean;
  defaultActorName: string;
}

function buildDraftKey(item: {
  stream_type: ProductionStreamType;
  menu_product_id?: number | null;
  product_name_snapshot: string;
  flavor?: string | null;
  size_label?: string | null;
}): string {
  if (item.stream_type === "custom") {
    return `custom::${(item.flavor || item.product_name_snapshot).toLowerCase()}::${(item.size_label || "").toLowerCase()}`;
  }
  if (item.menu_product_id) {
    return `${item.stream_type}::menu::${item.menu_product_id}`;
  }
  return `${item.stream_type}::name::${item.product_name_snapshot.toLowerCase()}::${(item.size_label || "").toLowerCase()}`;
}

export const ProductionInputView: React.FC<ProductionInputViewProps> = ({
  canEditPastDates,
  defaultActorName,
}) => {
  const queryClient = useQueryClient();
  const todayIso = getTodayIsoLocal();

  // Batch draft state
  const [productionDate, setProductionDate] = useState<string>(todayIso);
  const [activeStream, setActiveStream] = useState<ProductionStreamType>("cake_ready");
  const [search, setSearch] = useState("");
  const [flavorFilter, setFlavorFilter] = useState<string>("all");
  const [draftMap, setDraftMap] = useState<Record<string, DraftQueueItem>>({});
  const [openRejectKey, setOpenRejectKey] = useState<string | null>(null);
  const [batchNotes, setBatchNotes] = useState("");
  const [mobileQueueOpen, setMobileQueueOpen] = useState(false);

  // Custom cake builder state
  const [customFlavor, setCustomFlavor] = useState("Double Choco");
  const [customSize, setCustomSize] = useState("16 cm");
  const [customQtyGood, setCustomQtyGood] = useState(1);
  const [customQtyReject, setCustomQtyReject] = useState(0);
  const [customRejectReason, setCustomRejectReason] = useState(REJECT_REASONS[0]);

  // AI Smart Paste state
  const [showSmartPaste, setShowSmartPaste] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [parsedResult, setParsedResult] = useState<ProductionParseTextResponse | null>(null);
  const [parsedDrafts, setParsedDrafts] = useState<ParsedProductionItem[]>([]);

  // History log filters & edit dialog
  const [logDateFilter, setLogDateFilter] = useState<string>(todayIso);
  const [logStreamFilter, setLogStreamFilter] = useState<string>("all");
  const [onlyRejectLog, setOnlyRejectLog] = useState(false);
  const [editingEntry, setEditingEntry] = useState<ProductionEntry | null>(null);
  const [editGood, setEditGood] = useState("0");
  const [editReject, setEditReject] = useState("0");
  const [editReason, setEditReason] = useState("");
  const [editSizeLabel, setEditSizeLabel] = useState("");
  const [editNotes, setEditNotes] = useState("");

  const {
    data: catalog,
    isLoading: catalogLoading,
    isError: catalogError,
    refetch: refetchCatalog,
  } = useQuery({
    queryKey: ["production-catalog"],
    queryFn: () => getProductionCatalog(),
  });

  const {
    data: logEntries = [],
    isLoading: logsLoading,
    isError: logsError,
    refetch: refetchLogs,
  } = useQuery({
    queryKey: ["production-entries", logDateFilter, logStreamFilter, onlyRejectLog],
    queryFn: () =>
      getProductionEntries({
        start_date: logDateFilter || undefined,
        end_date: logDateFilter || undefined,
        stream_type: logStreamFilter !== "all" ? logStreamFilter : undefined,
        only_reject: onlyRejectLog,
        limit: 200,
      }),
  });

  const catalogByStream = useMemo(() => {
    const grouped: Record<ProductionStreamType, ProductionCatalogItem[]> = {
      cake_ready: [],
      cake_stock: [],
      batch_pastry: [],
      custom: [],
    };
    for (const item of catalog?.items || []) {
      const stream = classifyCatalogStream(item);
      grouped[stream].push(item);
    }
    return grouped;
  }, [catalog?.items]);

  const filteredCatalogItems = useMemo(() => {
    const list = catalogByStream[activeStream] || [];
    const q = search.trim().toLowerCase();
    return list.filter((it) => {
      if (flavorFilter !== "all") {
        const bf = extractBaseFlavorFromItem(it);
        if (bf.toLowerCase() !== flavorFilter.toLowerCase()) return false;
      }
      if (q) {
        const hay = `${it.name} ${it.category} ${it.base_flavor || ""} ${it.cake_size || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalogByStream, activeStream, flavorFilter, search]);

  const customMappingMatch = useMemo(() => {
    const cf = customFlavor.trim().toLowerCase();
    const cs = customSize.trim().toLowerCase();
    return (catalog?.custom_mappings || []).find(
      (m) => m.custom_flavor.toLowerCase() === cf && m.size_label.toLowerCase() === cs && m.is_active
    );
  }, [catalog?.custom_mappings, customFlavor, customSize]);

  const draftList = useMemo(() => Object.values(draftMap), [draftMap]);
  const totalDraftGood = useMemo(
    () => draftList.reduce((acc, it) => acc + (Number(it.qty_good) || 0), 0),
    [draftList]
  );
  const totalDraftReject = useMemo(
    () => draftList.reduce((acc, it) => acc + (Number(it.qty_reject) || 0), 0),
    [draftList]
  );

  const upsertDraftDelta = (
    item: {
      stream_type: ProductionStreamType;
      menu_product_id?: number | null;
      product_name_snapshot: string;
      category_snapshot?: string | null;
      flavor?: string | null;
      size_label?: string | null;
    },
    deltaGood: number,
    deltaReject = 0
  ) => {
    const key = buildDraftKey(item);
    setDraftMap((prev) => {
      const cur = prev[key] || {
        key,
        ...item,
        qty_good: 0,
        qty_reject: 0,
        reject_reason: null,
        notes: null,
      };
      const nextGood = Math.max(0, Number((cur.qty_good + deltaGood).toFixed(2)));
      const nextReject = Math.max(0, Number((cur.qty_reject + deltaReject).toFixed(2)));
      if (nextGood === 0 && nextReject === 0) {
        const clone = { ...prev };
        delete clone[key];
        return clone;
      }
      return {
        ...prev,
        [key]: {
          ...cur,
          qty_good: nextGood,
          qty_reject: nextReject,
        },
      };
    });
  };

  const setDraftExact = (
    item: {
      stream_type: ProductionStreamType;
      menu_product_id?: number | null;
      product_name_snapshot: string;
      category_snapshot?: string | null;
      flavor?: string | null;
      size_label?: string | null;
    },
    patch: Partial<Pick<DraftQueueItem, "qty_good" | "qty_reject" | "reject_reason" | "notes">>
  ) => {
    const key = buildDraftKey(item);
    setDraftMap((prev) => {
      const cur = prev[key] || {
        key,
        ...item,
        qty_good: 0,
        qty_reject: 0,
        reject_reason: null,
        notes: null,
      };
      const next: DraftQueueItem = { ...cur, ...patch };
      if ((next.qty_good || 0) <= 0 && (next.qty_reject || 0) <= 0) {
        const clone = { ...prev };
        delete clone[key];
        return clone;
      }
      return { ...prev, [key]: next };
    });
  };

  const addCustomToDraft = () => {
    if (!customFlavor.trim() || !customSize.trim()) {
      toast.error("Rasa dan ukuran loyang wajib dipilih untuk Custom Cake.");
      return;
    }
    if (customQtyGood <= 0 && customQtyReject <= 0) {
      toast.error("Isi minimal qty bagus atau qty reject lebih dari 0.");
      return;
    }
    const nameSnap = `Custom Cake - ${customFlavor.trim()} (${customSize.trim()})`;
    upsertDraftDelta(
      {
        stream_type: "custom",
        menu_product_id: null,
        product_name_snapshot: nameSnap,
        category_snapshot: "Custom Cake",
        flavor: customFlavor.trim(),
        size_label: customSize.trim(),
      },
      customQtyGood,
      customQtyReject
    );
    if (customQtyReject > 0) {
      const key = buildDraftKey({
        stream_type: "custom",
        product_name_snapshot: nameSnap,
        flavor: customFlavor.trim(),
        size_label: customSize.trim(),
      });
      setDraftMap((prev) =>
        prev[key] ? { ...prev, [key]: { ...prev[key], reject_reason: customRejectReason } } : prev
      );
    }
    toast.success(`${nameSnap} masuk antrean (${customQtyGood} bagus, ${customQtyReject} reject).`);
  };

  const copyYesterdayMutation = useMutation({
    mutationFn: () => getProductionYesterdayPattern(productionDate),
    onSuccess: (res) => {
      if (!res.entries || res.entries.length === 0) {
        toast.info("Belum ditemukan catatan produksi dari hari sebelumnya.");
        return;
      }
      const next: Record<string, DraftQueueItem> = { ...draftMap };
      for (const e of res.entries) {
        const k = buildDraftKey(e);
        next[k] = {
          key: k,
          stream_type: e.stream_type,
          menu_product_id: e.menu_product_id,
          product_name_snapshot: e.product_name_snapshot,
          category_snapshot: e.category_snapshot,
          flavor: e.flavor,
          size_label: e.size_label,
          qty_good: e.qty_good,
          qty_reject: 0,
        };
      }
      setDraftMap(next);
      toast.success(
        `Menyalin ${res.entries.length} item pola produksi (${res.source_date}). Cek qty lalu simpan.`
      );
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyalin pola produksi kemarin.");
    },
  });

  const parseTextMutation = useMutation({
    mutationFn: () => parseProductionText(pasteText),
    onSuccess: (res) => {
      setParsedResult(res);
      setParsedDrafts(res.data?.items || []);
      if (res.production_date && /^\d{4}-\d{2}-\d{2}$/.test(res.production_date)) {
        setProductionDate(res.production_date);
      }
      toast.success(res.summary);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "AI Smart Paste gagal memproses teks.");
    },
  });

  const applyParsedToQueue = () => {
    const missingCustom = parsedDrafts.some(
      (it) => it.stream_type === "custom" && !(it.size_label || "").trim()
    );
    if (missingCustom) {
      toast.error("Pilih ukuran loyang terlebih dahulu untuk item Custom sebelum masuk antrean.");
      return;
    }
    const next: Record<string, DraftQueueItem> = { ...draftMap };
    for (const it of parsedDrafts) {
      const k = buildDraftKey(it);
      next[k] = {
        key: k,
        stream_type: it.stream_type,
        menu_product_id: it.menu_product_id,
        product_name_snapshot: it.product_name_snapshot,
        category_snapshot: it.category_snapshot,
        flavor: it.flavor,
        size_label: it.size_label,
        qty_good: it.qty_good,
        qty_reject: it.qty_reject,
        reject_reason: it.reject_reason,
        notes: it.notes,
      };
    }
    setDraftMap(next);
    setParsedResult(null);
    setParsedDrafts([]);
    setPasteText("");
    setShowSmartPaste(false);
    toast.success("Hasil Smart Paste dimasukkan ke antrean simpan.");
  };

  const submitBatchMutation = useMutation({
    mutationFn: async () => {
      if (draftList.length === 0) {
        throw new Error("Antrean input masih kosong.");
      }
      const entries: ProductionEntryInput[] = draftList.map((d) => ({
        stream_type: d.stream_type,
        menu_product_id: d.menu_product_id ?? undefined,
        product_name_snapshot: d.product_name_snapshot,
        category_snapshot: d.category_snapshot ?? undefined,
        flavor: d.flavor ?? undefined,
        size_label: d.size_label ?? undefined,
        qty_good: d.qty_good,
        qty_reject: d.qty_reject,
        reject_reason: d.qty_reject > 0 ? d.reject_reason || "Lainnya" : undefined,
        notes: d.notes ?? undefined,
      }));
      return createProductionBatch({
        production_date: productionDate || todayIso,
        source_channel: showSmartPaste ? "web_smart_paste" : "web_quick",
        performed_by: defaultActorName || "Staf Dapur",
        notes: batchNotes.trim() || undefined,
        entries,
      });
    },
    onSuccess: (res) => {
      setDraftMap({});
      setBatchNotes("");
      setOpenRejectKey(null);
      setMobileQueueOpen(false);
      queryClient.invalidateQueries({ queryKey: ["production-entries"] });
      queryClient.invalidateQueries({ queryKey: ["base-cake-stock"] });
      queryClient.invalidateQueries({ queryKey: ["production-dashboard"] });
      if (res.deficit_items && res.deficit_items.length > 0) {
        toast.warning(
          `Batch tersimpan (${res.batch.entry_count} item), namun ${res.deficit_items.length} varian Cake Stock menjadi minus/defisit.`
        );
      } else {
        toast.success(
          `Batch produksi ${res.batch.production_date} tersimpan (${formatQty(res.batch.total_good)} bagus, ${formatQty(res.batch.total_reject)} reject).`
        );
      }
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || err?.message || "Gagal menyimpan batch produksi.");
    },
  });

  const updateEntryMutation = useMutation({
    mutationFn: async () => {
      if (!editingEntry) throw new Error("Tidak ada baris dipilih.");
      return updateProductionEntry(editingEntry.id, {
        qty_good: Number(editGood) || 0,
        qty_reject: Number(editReject) || 0,
        reject_reason: Number(editReject) > 0 ? editReason || "Lainnya" : undefined,
        size_label:
          editingEntry.stream_type === "custom"
            ? editSizeLabel.trim() || editingEntry.size_label || undefined
            : undefined,
        notes: editNotes.trim() || undefined,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-entries"] });
      queryClient.invalidateQueries({ queryKey: ["base-cake-stock"] });
      queryClient.invalidateQueries({ queryKey: ["production-dashboard"] });
      toast.success("Catatan produksi diperbarui.");
      setEditingEntry(null);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mengubah catatan produksi.");
    },
  });

  const deleteEntryMutation = useMutation({
    mutationFn: (id: number) => deleteProductionEntry(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-entries"] });
      queryClient.invalidateQueries({ queryKey: ["base-cake-stock"] });
      queryClient.invalidateQueries({ queryKey: ["production-dashboard"] });
      toast.success("Baris produksi dihapus dan mutasi Cake Stock dikembalikan.");
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menghapus baris produksi.");
    },
  });

  const openEditModal = (entry: ProductionEntry) => {
    setEditingEntry(entry);
    setEditGood(String(entry.qty_good));
    setEditReject(String(entry.qty_reject));
    setEditReason(entry.reject_reason || REJECT_REASONS[0]);
    setEditSizeLabel(entry.size_label || "");
    setEditNotes(entry.notes || "");
  };

  const renderQueuePanelBody = (inSheet = false) => (
    <div className="space-y-3">
      {draftList.length === 0 ? (
        <div className="py-8 text-center text-xs text-[var(--ledger-muted)] space-y-1">
          <p className="font-semibold text-[var(--ledger-ink)]">Belum ada item di antrean.</p>
          <p>Ketuk + pada produk untuk menambah, atau pakai Salin Pola Kemarin / AI Smart Paste.</p>
        </div>
      ) : (
        <div
          className={cn(
            "divide-y divide-[color:var(--ledger-hairline)] sheet-scroll-contain",
            inSheet ? "max-h-[42dvh]" : "max-h-72"
          )}
        >
          {draftList.map((d) => (
            <div key={d.key} className="py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-[var(--ledger-ink)] truncate">
                  {d.product_name_snapshot}
                </div>
                <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums">
                  {getStreamLabel(d.stream_type)}
                  {d.size_label ? ` · ${d.size_label}` : ""}
                  {" · "}Bagus {formatQty(d.qty_good)}
                  {d.qty_reject > 0
                    ? `, Reject ${formatQty(d.qty_reject)} (${d.reject_reason || "Lainnya"})`
                    : ""}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Hapus ${d.product_name_snapshot} dari antrean`}
                onClick={() =>
                  setDraftMap((prev) => {
                    const next = { ...prev };
                    delete next[d.key];
                    return next;
                  })
                }
                className="h-11 w-11 p-0 text-[var(--ledger-muted)] hover:text-[var(--signal-unpaid)] shrink-0"
              >
                <Trash2 className="w-4 h-4" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-1">
        <label
          htmlFor={inSheet ? "sheet-batch-notes" : "prod-batch-notes"}
          className="text-[11px] font-semibold text-[var(--ledger-muted)] block"
        >
          Catatan Shift / Batch (Opsional)
        </label>
        <Input
          id={inSheet ? "sheet-batch-notes" : "prod-batch-notes"}
          value={batchNotes}
          onChange={(e) => setBatchNotes(e.target.value)}
          placeholder="Contoh: Shift pagi / tambahan weekend"
          className="h-11 text-xs bg-[var(--ledger-surface)]"
        />
      </div>

      <Button
        type="button"
        disabled={draftList.length === 0 || submitBatchMutation.isPending}
        onClick={() => submitBatchMutation.mutate()}
        className="ledger-press h-12 w-full text-xs font-bold gap-2 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
      >
        {submitBatchMutation.isPending ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <CheckCircle2 className="w-4 h-4" />
        )}
        <span>Simpan Batch ({formatQty(totalDraftGood)} Bagus)</span>
      </Button>
    </div>
  );

  return (
    <div className={cn("space-y-4", draftList.length > 0 && "pb-28 xl:pb-0")}>
      {/* Flat Action Toolbar directly on canvas */}
      <div className="pb-3 border-b border-[color:var(--ledger-hairline)] flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 flex-1 items-end">
          <div className="sm:col-span-4 space-y-1">
            <label
              htmlFor="prod-batch-date"
              className="text-[11px] font-semibold text-[var(--ledger-muted)] block"
            >
              Tanggal Produksi
            </label>
            <Input
              id="prod-batch-date"
              type="date"
              value={productionDate}
              max={todayIso}
              onChange={(e) => setProductionDate(e.target.value)}
              className="h-11 text-xs w-full bg-[var(--ledger-surface)]"
            />
          </div>

          <div className="sm:col-span-8 grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={copyYesterdayMutation.isPending}
              onClick={() => copyYesterdayMutation.mutate()}
              className="ledger-press h-11 px-3 text-xs font-semibold gap-1.5 justify-center bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]"
            >
              {copyYesterdayMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <ClipboardCopy className="w-4 h-4 text-[var(--brand-accent-ink)] shrink-0" />
              )}
              <span className="truncate">Salin Pola Kemarin</span>
            </Button>
            <Button
              type="button"
              variant={showSmartPaste ? "default" : "outline"}
              onClick={() => setShowSmartPaste((v) => !v)}
              className={cn(
                "ledger-press h-11 px-3 text-xs font-semibold gap-1.5 justify-center",
                showSmartPaste
                  ? "bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                  : "bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]"
              )}
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span className="truncate">AI Smart Paste</span>
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className="text-[var(--ledger-muted)] font-medium">
            Antrean: <strong className="text-[var(--ledger-ink)]">{draftList.length} item</strong>
          </span>
          <span className="text-[var(--ledger-hairline)]">·</span>
          <span className="font-semibold text-[var(--brand-accent-ink)]">
            Bagus {formatQty(totalDraftGood)}
          </span>
          {totalDraftReject > 0 && (
            <>
              <span className="text-[var(--ledger-hairline)]">·</span>
              <span className="font-semibold text-[var(--signal-unpaid)]">
                Reject {formatQty(totalDraftReject)}
              </span>
            </>
          )}
        </div>
      </div>

      {/* AI Smart Paste Single Sheet */}
      {showSmartPaste && (
        <section className="rounded-xl border border-[color:var(--brand-soft-border)] bg-[var(--ledger-surface)] p-3.5 sm:p-4 space-y-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--brand-accent-ink)]" />
              <span>AI Smart Paste Catatan Dapur</span>
            </h3>
            <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
              Tempel catatan teks/WhatsApp lalu AI akan memetakan stream, qty bagus/reject, dan memvalidasi stok base cake.
            </p>
          </div>

          <Textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={3}
            placeholder="Contoh: Bikin cake stock coklat 16cm 6, vanilla 14cm 4, bogel belgian 8 reject 1 penyok, custom double choco 18cm 2"
            className="bg-[var(--ledger-canvas)]/50"
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={parseTextMutation.isPending || pasteText.trim().length < 3}
              onClick={() => parseTextMutation.mutate()}
              className="ledger-press h-11 px-4 text-xs font-semibold gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              {parseTextMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>Ekstrak &amp; Cek Stok</span>
            </Button>
            {parsedResult && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setParsedResult(null);
                  setParsedDrafts([]);
                }}
                className="h-11 px-3 text-xs"
              >
                Bersihkan Hasil
              </Button>
            )}
          </div>

          {parsedResult && (
            <div className="pt-3 border-t border-[color:var(--ledger-hairline)] space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--ledger-ink)]">{parsedResult.summary}</span>
                <Badge
                  variant="outline"
                  className={
                    parsedResult.status === "warning"
                      ? "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[color:var(--signal-dp-border)]"
                      : "bg-[var(--signal-cleared-soft)] text-[var(--brand-soft-ink)] border-[color:var(--signal-cleared-border)]"
                  }
                >
                  {parsedResult.status === "warning" ? "Perlu Cek" : "Siap Simpan"}
                </Badge>
              </div>

              {parsedResult.data.deficit_warnings.length > 0 && (
                <div className="rounded-lg bg-[var(--signal-dp-soft)] px-3 py-2 text-[11px] text-[var(--signal-dp)] space-y-1">
                  {parsedResult.data.deficit_warnings.map((w, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>
                        Stok minus: {w.base_menu_name} diproyeksikan menjadi{" "}
                        {formatQty(w.projected_balance)} saat menyimpan {w.product_name}.
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {parsedDrafts.length > 0 && (
                <div className="divide-y divide-[color:var(--ledger-hairline)] border-y border-[color:var(--ledger-hairline)]">
                  {parsedDrafts.map((it, idx) => (
                    <div
                      key={idx}
                      className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="font-semibold text-[var(--ledger-ink)]">
                          {it.product_name_snapshot}
                        </div>
                        <div className="text-[11px] text-[var(--ledger-muted)]">
                          {getStreamLabel(it.stream_type)}
                          {it.flavor ? ` · ${it.flavor}` : ""}
                          {it.size_label ? ` · ${it.size_label}` : ""}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {it.stream_type === "custom" && (
                          <select
                            aria-label={`Ukuran loyang untuk ${it.product_name_snapshot}`}
                            value={it.size_label || ""}
                            onChange={(e) => {
                              const val = e.target.value;
                              setParsedDrafts((prev) =>
                                prev.map((row, rIdx) =>
                                  rIdx === idx
                                    ? {
                                        ...row,
                                        size_label: val || null,
                                        needs_size_clarification: !val,
                                      }
                                    : row
                                )
                              );
                            }}
                            className="h-11 rounded-md border border-input bg-background px-2.5 text-xs"
                          >
                            <option value="">Pilih ukuran...</option>
                            {(catalog?.standard_sizes || []).map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        )}
                        <span className="font-semibold text-[var(--brand-accent-ink)] tabular-nums">
                          Bagus {formatQty(it.qty_good)}
                        </span>
                        {it.qty_reject > 0 && (
                          <span className="font-semibold text-[var(--signal-unpaid)] tabular-nums">
                            Reject {formatQty(it.qty_reject)} ({it.reject_reason || "-"})
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end pt-1">
                <Button
                  type="button"
                  disabled={parsedDrafts.length === 0}
                  onClick={applyParsedToQueue}
                  className="ledger-press h-11 px-4 text-xs font-semibold gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Masukkan ke Antrean Input</span>
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Main Grid: Stream Selector + Direct Cards (max 1 box deep) + Desktop Sidebar */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-8 space-y-3 min-w-0">
          {/* Stream Selector Strip */}
          <div
            className="grid grid-cols-2 md:grid-cols-4 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden divide-x divide-y md:divide-y-0 divide-[color:var(--ledger-hairline)]"
            role="tablist"
            aria-label="Pilih stream produksi"
          >
            {STREAM_OPTIONS.map((st) => {
              const selected = activeStream === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setActiveStream(st.id);
                    setSearch("");
                    setFlavorFilter("all");
                  }}
                  className={cn(
                    "ledger-press min-h-[52px] px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-accent)]",
                    selected
                      ? "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] font-bold"
                      : "text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]/50 font-medium"
                  )}
                >
                  <div className="text-xs leading-tight truncate">{st.shortLabel}</div>
                  <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums truncate mt-0.5">
                    {st.id === "custom" ? "Rasa & ukuran" : `${catalogByStream[st.id].length} SKU`}
                  </div>
                </button>
              );
            })}
          </div>

          {activeStream === "custom" ? (
            <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3.5 sm:p-4 space-y-4">
              <div>
                <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                  Input Custom Cake (Wajib Rasa &amp; Ukuran)
                </h3>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  Ketuk varian rasa dan diameter loyang untuk otomatis memotong Cake Stock sesuai mapping.
                </p>
              </div>

              <div className="space-y-2">
                <span className="text-xs font-semibold text-[var(--ledger-ink)] block">
                  1. Pilih Rasa Custom
                </span>
                <div className="flex flex-wrap gap-2">
                  {(catalog?.custom_flavors || ["Double Choco", "Vanilla Fruit", "Red Velvet", "Mocca"]).map(
                    (fl) => {
                      const active = customFlavor === fl;
                      return (
                        <button
                          key={fl}
                          type="button"
                          onClick={() => setCustomFlavor(fl)}
                          className={cn(
                            "ledger-press min-h-[44px] rounded-lg border px-3.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                            active
                              ? "border-[color:var(--brand-accent)] bg-[var(--brand-accent)] text-white"
                              : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                          )}
                        >
                          {fl}
                        </button>
                      );
                    }
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-xs font-semibold text-[var(--ledger-ink)] block">
                  2. Pilih Ukuran Loyang (Wajib)
                </span>
                <div className="flex flex-wrap gap-2">
                  {(catalog?.standard_sizes || ["14 cm", "16 cm", "18 cm", "20 cm", "22 cm"]).map((sz) => {
                    const active = customSize === sz;
                    return (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => setCustomSize(sz)}
                        className={cn(
                          "ledger-press min-h-[44px] rounded-lg border px-3.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                          active
                            ? "border-[color:var(--brand-accent)] bg-[var(--brand-accent)] text-white"
                            : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                        )}
                      >
                        {sz}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                className={cn(
                  "rounded-lg px-3 py-2 text-[11px] flex items-center gap-2",
                  customMappingMatch
                    ? "bg-[var(--signal-cleared-soft)] text-[var(--brand-soft-ink)]"
                    : "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)]"
                )}
              >
                {!customMappingMatch && <AlertTriangle className="w-4 h-4 shrink-0" />}
                <span>
                  {customMappingMatch ? (
                    <>
                      Memotong otomatis {customMappingMatch.qty_per_unit}x{" "}
                      <strong>{customMappingMatch.base_menu_name}</strong>
                    </>
                  ) : (
                    `Kombinasi ${customFlavor} (${customSize}) belum memiliki mapping otomatis ke Cake Stock (fallback tetap berlaku jika tersedia).`
                  )}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                <div className="space-y-1">
                  <label htmlFor="custom-good-qty" className="text-[11px] font-semibold block">
                    Qty Bagus
                  </label>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setCustomQtyGood((q) => Math.max(0, q - 1))}
                      aria-label="Kurangi qty custom bagus"
                      className="ledger-press h-12 w-12 p-0 shrink-0"
                    >
                      <Minus className="w-4 h-4" />
                    </Button>
                    <Input
                      id="custom-good-qty"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      value={customQtyGood}
                      onChange={(e) => setCustomQtyGood(Math.max(0, Number(e.target.value) || 0))}
                      className="h-12 text-center font-bold tabular-nums"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setCustomQtyGood((q) => q + 1)}
                      aria-label="Tambah qty custom bagus"
                      className="ledger-press h-12 w-12 p-0 shrink-0 border-[color:var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                    >
                      <Plus className="w-4 h-4" />
                    </Button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="custom-reject-qty" className="text-[11px] font-semibold block">
                    Qty Reject
                  </label>
                  <Input
                    id="custom-reject-qty"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    value={customQtyReject}
                    onChange={(e) => setCustomQtyReject(Math.max(0, Number(e.target.value) || 0))}
                    className="h-12 text-center font-semibold tabular-nums"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="custom-reject-reason" className="text-[11px] font-semibold block">
                    Alasan Reject
                  </label>
                  <select
                    id="custom-reject-reason"
                    value={customRejectReason}
                    onChange={(e) => setCustomRejectReason(e.target.value)}
                    disabled={customQtyReject <= 0}
                    className="h-12 w-full rounded-md border border-input bg-background px-2.5 text-xs disabled:opacity-50"
                  >
                    {REJECT_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <Button
                type="button"
                onClick={addCustomToDraft}
                className="ledger-press h-12 w-full sm:w-auto px-5 text-xs font-bold gap-2 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                <Plus className="w-4 h-4" />
                <span>Tambahkan Custom Cake ke Antrean</span>
              </Button>
            </section>
          ) : (
            <div className="space-y-3">
              {/* Direct search + flavor chips on canvas */}
              <div className="flex flex-col md:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[var(--ledger-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={`Cari produk di ${getStreamLabel(activeStream)}...`}
                    className="h-11 pl-9 text-xs bg-[var(--ledger-surface)]"
                  />
                </div>
                {(activeStream === "cake_stock" || activeStream === "cake_ready") && (
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                    {["all", ...CAKE_BASE_FLAVORS].map((fl) => (
                      <Button
                        key={fl}
                        type="button"
                        variant={flavorFilter === fl ? "default" : "outline"}
                        onClick={() => setFlavorFilter(fl)}
                        className={cn(
                          "ledger-press h-11 px-3 text-xs shrink-0",
                          flavorFilter === fl
                            ? "bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                            : "bg-[var(--ledger-surface)]"
                        )}
                      >
                        {fl === "all" ? "Semua Rasa" : fl}
                      </Button>
                    ))}
                  </div>
                )}
              </div>

              {catalogLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5" aria-busy="true">
                  {[1, 2, 3, 4].map((s) => (
                    <div
                      key={s}
                      className="h-[118px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse"
                    />
                  ))}
                </div>
              ) : catalogError ? (
                <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] py-10 text-center space-y-2 text-xs">
                  <AlertCircle className="w-6 h-6 text-[var(--signal-unpaid)] mx-auto" />
                  <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat katalog produksi.</p>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => refetchCatalog()}
                    className="h-11 px-4"
                  >
                    Coba Lagi
                  </Button>
                </div>
              ) : filteredCatalogItems.length === 0 ? (
                <div className="py-10 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]/50 text-xs text-[var(--ledger-muted)] space-y-1">
                  <p className="font-semibold text-[var(--ledger-ink)]">Tidak ada item ditemukan.</p>
                  <p>Ubah kata kunci pencarian atau sinkronkan Katalog Produksi terlebih dahulu.</p>
                </div>
              ) : (
                /* 1-box-deep product tap cards directly on canvas */
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {filteredCatalogItems.map((item) => {
                    const payloadMeta = {
                      stream_type: activeStream,
                      menu_product_id: item.id,
                      product_name_snapshot: item.name,
                      category_snapshot: item.category,
                      flavor: item.base_flavor || extractBaseFlavorFromItem(item),
                      size_label: item.cake_size || null,
                    };
                    const key = buildDraftKey(payloadMeta);
                    const draft = draftMap[key];
                    const qtyGood = draft?.qty_good ?? 0;
                    const qtyReject = draft?.qty_reject ?? 0;
                    const showRejectPanel = openRejectKey === key || qtyReject > 0;

                    return (
                      <div
                        key={item.id}
                        className={cn(
                          "rounded-xl border p-3 space-y-2.5 transition-colors",
                          qtyGood > 0 || qtyReject > 0
                            ? "border-[color:var(--brand-accent)] bg-[var(--brand-soft)]/55"
                            : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[var(--ledger-ink)] leading-snug">
                              {item.name}
                            </div>
                            <div className="text-[11px] text-[var(--ledger-muted)] truncate">
                              {item.category}
                              {item.cake_size ? ` · ${item.cake_size}` : ""}
                            </div>
                          </div>
                          <Button
                            type="button"
                            variant={showRejectPanel ? "destructive" : "outline"}
                            onClick={() =>
                              setOpenRejectKey((cur) => (cur === key ? null : key))
                            }
                            className="ledger-press min-h-[44px] px-3 text-[11px] font-semibold shrink-0 tabular-nums"
                          >
                            {qtyReject > 0 ? `Reject: ${formatQty(qtyReject)}` : "+ Reject"}
                          </Button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => upsertDraftDelta(payloadMeta, -1)}
                            aria-label={`Kurangi ${item.name}`}
                            className="ledger-press h-12 w-12 p-0 bg-[var(--ledger-canvas)]/60 shrink-0"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step="1"
                            aria-label={`Qty bagus ${item.name}`}
                            value={qtyGood === 0 ? "" : qtyGood}
                            placeholder="0"
                            onChange={(e) => {
                              const val = Math.max(0, Number(e.target.value) || 0);
                              setDraftExact(payloadMeta, { qty_good: val });
                            }}
                            className="h-12 w-[72px] text-center font-bold tabular-nums bg-[var(--ledger-surface)] shrink-0"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => upsertDraftDelta(payloadMeta, 1)}
                            aria-label={`Tambah 1 ${item.name}`}
                            className="ledger-press h-12 w-12 p-0 border-[color:var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] shrink-0"
                          >
                            <Plus className="w-4 h-4" />
                          </Button>

                          {(activeStream === "batch_pastry" || activeStream === "cake_stock") && (
                            <div className="flex items-center gap-2 ml-auto sm:ml-1">
                              {[5, 10, 20].map((inc) => (
                                <Button
                                  key={inc}
                                  type="button"
                                  variant="secondary"
                                  onClick={() => upsertDraftDelta(payloadMeta, inc)}
                                  className="ledger-press h-11 min-w-[44px] px-2.5 text-xs font-semibold tabular-nums"
                                >
                                  +{inc}
                                </Button>
                              ))}
                            </div>
                          )}
                        </div>

                        {showRejectPanel && (
                          <div className="pt-2 border-t border-[color:var(--ledger-hairline)] grid grid-cols-12 gap-2 items-center">
                            <div className="col-span-4">
                              <Input
                                type="number"
                                inputMode="decimal"
                                min={0}
                                aria-label={`Qty reject ${item.name}`}
                                value={qtyReject === 0 ? "" : qtyReject}
                                placeholder="Reject"
                                onChange={(e) =>
                                  setDraftExact(payloadMeta, {
                                    qty_reject: Math.max(0, Number(e.target.value) || 0),
                                  })
                                }
                                className="h-11 text-center font-semibold tabular-nums bg-[var(--ledger-surface)]"
                              />
                            </div>
                            <div className="col-span-8">
                              <select
                                aria-label={`Alasan reject ${item.name}`}
                                value={draft?.reject_reason || REJECT_REASONS[0]}
                                onChange={(e) =>
                                  setDraftExact(payloadMeta, { reject_reason: e.target.value })
                                }
                                className="h-11 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                              >
                                {REJECT_REASONS.map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Desktop Sticky Draft Sidebar */}
        <aside className="hidden xl:block xl:col-span-4 xl:sticky xl:top-20 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden">
          <div className="p-3.5 pb-2.5 border-b border-[color:var(--ledger-hairline)] flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[var(--ledger-ink)] tabular-nums">
              Antrean Simpan ({draftList.length})
            </h3>
            {draftList.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDraftMap({})}
                className="h-8 px-2 text-xs text-[var(--signal-unpaid)]"
              >
                Kosongkan
              </Button>
            )}
          </div>
          <div className="p-3.5">{renderQueuePanelBody(false)}</div>
        </aside>
      </div>

      {/* Flat Hairline Ledger Sheet for History Log (0 card-in-card nesting) */}
      <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden">
        <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)] flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div>
            <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
              Log Catatan Produksi Tersimpan
            </h3>
            <p className="text-[11px] text-[var(--ledger-muted)]">
              Riwayat entri per tanggal. Staf dapur dapat mengoreksi entri hari berjalan.
            </p>
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label="Filter tanggal log produksi"
              value={logDateFilter}
              onChange={(e) => setLogDateFilter(e.target.value)}
              className="h-11 text-xs sm:w-40"
            />
            <select
              aria-label="Filter stream log produksi"
              value={logStreamFilter}
              onChange={(e) => setLogStreamFilter(e.target.value)}
              className="h-11 rounded-md border border-input bg-background px-2.5 text-xs"
            >
              <option value="all">Semua Stream</option>
              <option value="cake_ready">Cake Ready</option>
              <option value="custom">Custom</option>
              <option value="cake_stock">Cake Stock</option>
              <option value="batch_pastry">Pastry &amp; Box</option>
            </select>
            <Button
              type="button"
              variant={onlyRejectLog ? "destructive" : "outline"}
              onClick={() => setOnlyRejectLog((v) => !v)}
              className="col-span-2 sm:col-span-1 h-11 px-3 text-xs font-semibold"
            >
              Hanya Reject
            </Button>
          </div>
        </div>

        <div className="p-0">
          {logsLoading ? (
            <div className="p-3.5 space-y-2" aria-busy="true">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-12 rounded-lg bg-[var(--ledger-recessed)]/50 animate-pulse"
                />
              ))}
            </div>
          ) : logsError ? (
            <div className="py-8 px-4 text-center space-y-2 text-xs">
              <AlertCircle className="w-5 h-5 text-[var(--signal-unpaid)] mx-auto" />
              <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat log produksi.</p>
              <Button type="button" variant="outline" onClick={() => refetchLogs()} className="h-11">
                Coba Lagi
              </Button>
            </div>
          ) : logEntries.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-[var(--ledger-muted)]">
              Belum ada catatan produksi untuk tanggal {logDateFilter || "terpilih"}.
            </div>
          ) : (
            <>
              {/* Flat divide-y rows on Mobile (zero nested boxes) */}
              <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)]">
                {logEntries.map((entry) => {
                  const rowEditable = canEditPastDates || entry.production_date === todayIso;
                  return (
                    <div key={entry.id} className="px-3.5 py-3 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-[var(--ledger-ink)]">
                            {entry.product_name_snapshot}
                          </div>
                          <div className="text-[11px] text-[var(--ledger-muted)]">
                            {entry.production_date} · {getStreamLabel(entry.stream_type)}
                            {entry.size_label ? ` · ${entry.size_label}` : ""}
                          </div>
                        </div>
                        {entry.is_stock_deficit && (
                          <Badge className="gap-1 bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[color:var(--signal-unpaid-border)] shrink-0">
                            <AlertTriangle className="w-3 h-3" />
                            <span>Defisit</span>
                          </Badge>
                        )}
                      </div>

                      {entry.reject_reason && entry.qty_reject > 0 && (
                        <div className="text-[11px] text-[var(--signal-unpaid)]">
                          Alasan reject: {entry.reject_reason}
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <div className="flex items-center gap-3 text-xs tabular-nums">
                          <span className="font-bold text-[var(--brand-accent-ink)]">
                            Bagus {formatQty(entry.qty_good)}
                          </span>
                          {entry.qty_reject > 0 && (
                            <span className="font-semibold text-[var(--signal-unpaid)]">
                              Reject {formatQty(entry.qty_reject)}
                            </span>
                          )}
                        </div>
                        {rowEditable ? (
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => openEditModal(entry)}
                              aria-label={`Edit entri ${entry.product_name_snapshot}`}
                              className="h-11 w-11 p-0 text-[var(--ledger-muted)] hover:text-[var(--brand-accent-ink)]"
                            >
                              <Edit3 className="w-4 h-4" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={deleteEntryMutation.isPending}
                              onClick={() => deleteEntryMutation.mutate(entry.id)}
                              aria-label={`Hapus entri ${entry.product_name_snapshot}`}
                              className="h-11 w-11 p-0 text-[var(--signal-unpaid)]"
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-[var(--ledger-muted)]">Terkunci</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Tablet / Desktop Table */}
              <div className="hidden md:block overflow-x-auto px-3.5 pb-2">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead>
                    <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                      <th className="py-2.5 pr-3 text-left font-semibold">Tanggal &amp; Stream</th>
                      <th className="py-2.5 px-2 text-left font-semibold">Produk</th>
                      <th className="py-2.5 px-2 text-right font-semibold">Bagus</th>
                      <th className="py-2.5 px-2 text-right font-semibold">Reject</th>
                      <th className="py-2.5 px-2 text-left font-semibold">Status Stok</th>
                      <th className="py-2.5 pl-2 text-right font-semibold">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                    {logEntries.map((entry) => {
                      const rowEditable = canEditPastDates || entry.production_date === todayIso;
                      return (
                        <tr key={entry.id} className="hover:bg-[var(--ledger-recessed)]/40">
                          <td className="py-2.5 pr-3 whitespace-nowrap">
                            <div className="font-medium text-[var(--ledger-ink)]">{entry.production_date}</div>
                            <div className="text-[11px] text-[var(--ledger-muted)]">
                              {getStreamLabel(entry.stream_type)}
                            </div>
                          </td>
                          <td className="py-2.5 px-2">
                            <div className="font-semibold text-[var(--ledger-ink)]">
                              {entry.product_name_snapshot}
                            </div>
                            {(entry.flavor || entry.size_label) && (
                              <div className="text-[11px] text-[var(--ledger-muted)]">
                                {[entry.flavor, entry.size_label].filter(Boolean).join(" · ")}
                              </div>
                            )}
                            {entry.reject_reason && entry.qty_reject > 0 && (
                              <div className="text-[11px] text-[var(--signal-unpaid)]">
                                Reject: {entry.reject_reason}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-right font-bold text-[var(--brand-accent-ink)]">
                            {formatQty(entry.qty_good)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-semibold text-[var(--signal-unpaid)]">
                            {formatQty(entry.qty_reject)}
                          </td>
                          <td className="py-2.5 px-2">
                            {entry.is_stock_deficit ? (
                              <Badge className="gap-1 bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[color:var(--signal-unpaid-border)]">
                                <AlertTriangle className="w-3 h-3" />
                                <span>Defisit Base</span>
                              </Badge>
                            ) : (
                              <span className="text-[11px] text-[var(--ledger-muted)]">Normal</span>
                            )}
                          </td>
                          <td className="py-2.5 pl-2 text-right">
                            {rowEditable ? (
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onClick={() => openEditModal(entry)}
                                  aria-label={`Edit entri ${entry.product_name_snapshot}`}
                                  className="h-10 w-10 p-0 text-[var(--ledger-muted)] hover:text-[var(--brand-accent-ink)]"
                                >
                                  <Edit3 className="w-4 h-4" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  disabled={deleteEntryMutation.isPending}
                                  onClick={() => deleteEntryMutation.mutate(entry.id)}
                                  aria-label={`Hapus entri ${entry.product_name_snapshot}`}
                                  className="h-10 w-10 p-0 text-[var(--ledger-muted)] hover:text-[var(--signal-unpaid)]"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </Button>
                              </div>
                            ) : (
                              <span className="text-[11px] text-[var(--ledger-muted)]">Terkunci</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Mobile & Tablet Sticky Bottom Checkout Dock */}
      {draftList.length > 0 && (
        <div
          className="xl:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]/95 backdrop-blur-md shadow-lg px-3 pt-2.5 pb-safe-dock"
        >
          <div className="max-w-3xl mx-auto flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => setMobileQueueOpen(true)}
              className="ledger-press min-h-[48px] flex-1 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/60 px-3 py-1.5 text-left flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--ledger-ink)] tabular-nums truncate">
                  {draftList.length} item di antrean
                </div>
                <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums truncate">
                  Bagus {formatQty(totalDraftGood)}
                  {totalDraftReject > 0 ? ` · Reject ${formatQty(totalDraftReject)}` : ""}
                </div>
              </div>
              <ChevronUp className="w-4 h-4 text-[var(--ledger-muted)] shrink-0" />
            </button>

            <Button
              type="button"
              disabled={submitBatchMutation.isPending}
              onClick={() => submitBatchMutation.mutate()}
              className="ledger-press h-12 px-4 shrink-0 text-xs font-bold gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              {submitBatchMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>Simpan ({formatQty(totalDraftGood)})</span>
            </Button>
          </div>
        </div>
      )}

      {/* Mobile Queue Detail Bottom Sheet */}
      <Sheet open={mobileQueueOpen} onOpenChange={setMobileQueueOpen}>
        <SheetContent
          side="bottom"
          className="rounded-t-2xl bg-[var(--ledger-surface)] border-t border-[color:var(--ledger-hairline)] pb-safe-dock max-h-[85dvh] overflow-hidden"
        >
          <SheetHeader className="text-left pb-2 border-b border-[color:var(--ledger-hairline)]">
            <div className="flex items-center justify-between gap-2 pr-8">
              <SheetTitle className="text-sm font-bold text-[var(--ledger-ink)] tabular-nums">
                Antrean Simpan ({draftList.length} item)
              </SheetTitle>
              {draftList.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setDraftMap({})}
                  className="h-9 px-2.5 text-xs text-[var(--signal-unpaid)]"
                >
                  Kosongkan
                </Button>
              )}
            </div>
            <SheetDescription className="text-[11px] text-[var(--ledger-muted)]">
              Periksa daftar item produksi sebelum menyimpan ke ledger harian.
            </SheetDescription>
          </SheetHeader>
          <div className="pt-3">{renderQueuePanelBody(true)}</div>
        </SheetContent>
      </Sheet>

      {/* Edit Production Entry Dialog */}
      <Dialog open={!!editingEntry} onOpenChange={(o) => !o && setEditingEntry(null)}>
        <DialogContent className="max-w-md bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-[var(--ledger-ink)]">
              Edit Catatan Produksi
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--ledger-muted)]">
              {editingEntry?.product_name_snapshot} ({editingEntry?.production_date}). Perubahan otomatis menghitung ulang saldo Cake Stock.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateEntryMutation.mutate();
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="edit-good" className="text-[11px] font-semibold block">
                  Qty Bagus
                </label>
                <Input
                  id="edit-good"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.5"
                  value={editGood}
                  onChange={(e) => setEditGood(e.target.value)}
                  className="h-12 font-bold tabular-nums"
                  required
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-reject" className="text-[11px] font-semibold block">
                  Qty Reject
                </label>
                <Input
                  id="edit-reject"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.5"
                  value={editReject}
                  onChange={(e) => setEditReject(e.target.value)}
                  className="h-12 font-semibold tabular-nums"
                />
              </div>
            </div>

            {Number(editReject) > 0 && (
              <div className="space-y-1">
                <label htmlFor="edit-reason" className="text-[11px] font-semibold block">
                  Alasan Reject
                </label>
                <select
                  id="edit-reason"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  className="h-11 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  {REJECT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {editingEntry?.stream_type === "custom" && (
              <div className="space-y-1">
                <label htmlFor="edit-size-label" className="text-[11px] font-semibold block">
                  Ukuran Loyang (Custom)
                </label>
                <Input
                  id="edit-size-label"
                  value={editSizeLabel}
                  onChange={(e) => setEditSizeLabel(e.target.value)}
                  className="h-11"
                  required
                />
              </div>
            )}

            <div className="space-y-1">
              <label htmlFor="edit-notes" className="text-[11px] font-semibold block">
                Catatan (Opsional)
              </label>
              <Input
                id="edit-notes"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="h-11"
              />
            </div>

            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditingEntry(null)}
                className="h-11 text-xs"
              >
                Batal
              </Button>
              <Button
                type="submit"
                disabled={updateEntryMutation.isPending}
                className="h-11 text-xs font-bold bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {updateEntryMutation.isPending && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
                Simpan Perubahan
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
