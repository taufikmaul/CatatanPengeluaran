import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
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
  const [initProdEditSnap, setInitProdEditSnap] = useState<string | null>(null);

  const curProdEditSnap = JSON.stringify({
    editGood,
    editReject,
    editReason,
    editSizeLabel,
    editNotes,
  });

  useEffect(() => {
    if (!editingEntry) {
      setInitProdEditSnap(null);
      return;
    }
    const t = window.setTimeout(() => setInitProdEditSnap((p) => p ?? curProdEditSnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingEntry]);

  const prodEditCloseGuard = useDirtyCloseConfirm(
    Boolean(editingEntry && initProdEditSnap !== null && curProdEditSnap !== initProdEditSnap),
    () => setEditingEntry(null)
  );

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
    toast.success(`${nameSnap} ditambahkan ke antrean (${customQtyGood} bagus, ${customQtyReject} reject).`);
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
        `Menyalin ${res.entries.length} item pola produksi dari ${res.source_date}. Cek qty lalu simpan.`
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
          editingEntry.stream_type === "custom" ? editSizeLabel.trim() || editingEntry.size_label || undefined : undefined,
        notes: editNotes.trim() || undefined,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-entries"] });
      queryClient.invalidateQueries({ queryKey: ["base-cake-stock"] });
      queryClient.invalidateQueries({ queryKey: ["production-dashboard"] });
      toast.success("Catatan produksi berhasil diperbarui.");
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

  return (
    <div className="space-y-4">
      {/* Top Action Bar */}
      <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
        <CardContent className="p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="space-y-1">
              <label htmlFor="prod-batch-date" className="text-[11px] font-semibold text-[var(--ledger-muted)] block">
                Tanggal Produksi
              </label>
              <Input
                id="prod-batch-date"
                type="date"
                value={productionDate}
                max={todayIso}
                onChange={(e) => setProductionDate(e.target.value)}
                className="h-11 text-xs w-44"
              />
            </div>
            <div className="pt-4 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={copyYesterdayMutation.isPending}
                onClick={() => copyYesterdayMutation.mutate()}
                className="h-11 px-3 text-xs font-semibold gap-1.5"
              >
                {copyYesterdayMutation.isPending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ClipboardCopy className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                )}
                <span>Salin Pola Kemarin</span>
              </Button>
              <Button
                type="button"
                variant={showSmartPaste ? "default" : "outline"}
                size="sm"
                onClick={() => setShowSmartPaste((v) => !v)}
                className="h-11 px-3 text-xs font-semibold gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>AI Smart Paste</span>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            <Badge variant="outline" className="px-2.5 py-1 text-xs">
              Antrean: {draftList.length} item
            </Badge>
            <Badge className="px-2.5 py-1 text-xs bg-emerald-100 text-emerald-900 border border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-200">
              Bagus: {formatQty(totalDraftGood)}
            </Badge>
            {totalDraftReject > 0 && (
              <Badge className="px-2.5 py-1 text-xs bg-rose-100 text-rose-900 border border-rose-300 dark:bg-rose-950/60 dark:text-rose-200">
                Reject: {formatQty(totalDraftReject)}
              </Badge>
            )}
          </div>
        </CardContent>
      </Card>

      {/* AI Smart Paste Drawer Card */}
      {showSmartPaste && (
        <Card className="border-blue-300 dark:border-blue-800 bg-blue-50/40 dark:bg-blue-950/20">
          <CardHeader className="p-3.5 pb-2">
            <CardTitle className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>AI Smart Paste Catatan Dapur (Teks / WhatsApp)</span>
            </CardTitle>
            <p className="text-[11px] text-[var(--ledger-muted)]">
              Tempel pesan produksi bebas lalu biarkan AI memetakan stream, qty bagus/reject, dan memvalidasi stok base cake.
            </p>
          </CardHeader>
          <CardContent className="p-3.5 pt-1 space-y-3">
            <Textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={3}
              placeholder="Contoh: Bikin cake stock coklat 16cm 6, vanilla 14cm 4, bogel belgian 8 reject 1 penyok, custom double choco 18cm 2"
              className="text-xs bg-[var(--ledger-surface)]"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={parseTextMutation.isPending || pasteText.trim().length < 3}
                onClick={() => parseTextMutation.mutate()}
                className="h-11 px-4 text-xs font-semibold gap-1.5"
              >
                {parseTextMutation.isPending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>Ekstrak &amp; Cek Stok</span>
              </Button>
              {parsedResult && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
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
              <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ledger-ink)]">{parsedResult.summary}</span>
                  <Badge
                    variant="outline"
                    className={
                      parsedResult.status === "warning"
                        ? "bg-amber-100 text-amber-900 border-amber-300"
                        : "bg-emerald-100 text-emerald-900 border-emerald-300"
                    }
                  >
                    {parsedResult.status === "warning" ? "Perlu Cek" : "Siap Simpan"}
                  </Badge>
                </div>

                {parsedResult.data.deficit_warnings.length > 0 && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-950 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800 space-y-1">
                    {parsedResult.data.deficit_warnings.map((w, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Peringatan stok minus: {w.base_menu_name} diproyeksikan menjadi{" "}
                          {formatQty(w.projected_balance)} saat menyimpan {w.product_name}.
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {parsedDrafts.length > 0 && (
                  <div className="space-y-2">
                    {parsedDrafts.map((it, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-[color:var(--ledger-hairline)] p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold text-[var(--ledger-ink)]">
                            {it.product_name_snapshot}
                          </div>
                          <div className="text-[11px] text-[var(--ledger-muted)]">
                            {getStreamLabel(it.stream_type)}
                            {it.flavor ? ` | ${it.flavor}` : ""}
                            {it.size_label ? ` | ${it.size_label}` : ""}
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
                              className="h-9 rounded-md border border-input bg-background px-2 text-xs"
                            >
                              <option value="">Pilih ukuran...</option>
                              {(catalog?.standard_sizes || []).map((s) => (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              ))}
                            </select>
                          )}
                          <Badge variant="outline" className="tabular-nums">
                            Bagus {formatQty(it.qty_good)}
                          </Badge>
                          {it.qty_reject > 0 && (
                            <Badge className="bg-rose-100 text-rose-900 border-rose-300 tabular-nums">
                              Reject {formatQty(it.qty_reject)} ({it.reject_reason || "-"})
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <Button
                    type="button"
                    size="sm"
                    disabled={parsedDrafts.length === 0}
                    onClick={applyParsedToQueue}
                    className="h-10 px-4 text-xs font-semibold gap-1.5"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Masukkan ke Antrean Input</span>
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Main Grid: Stream Tap Board + Sticky Draft Summary */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-8 space-y-3">
          {/* Stream Selector Tabs (>=44px tap targets) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="tablist" aria-label="Pilih stream produksi">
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
                  className={`min-h-[48px] rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    selected
                      ? "border-blue-600 bg-blue-50/90 text-blue-900 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-100 font-bold"
                      : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] font-medium"
                  }`}
                >
                  <div className="text-xs leading-tight">{st.shortLabel}</div>
                  <div className="text-[10px] text-[var(--ledger-muted)] truncate mt-0.5">
                    {st.id === "custom" ? "Pilih rasa & size" : `${catalogByStream[st.id].length} SKU`}
                  </div>
                </button>
              );
            })}
          </div>

          {activeStream === "custom" ? (
            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardHeader className="p-3.5 pb-2">
                <CardTitle className="text-sm font-bold text-[var(--ledger-ink)]">
                  Input Custom Cake (Wajib Rasa &amp; Ukuran)
                </CardTitle>
                <p className="text-[11px] text-[var(--ledger-muted)]">
                  Pilih varian rasa dan diameter loyang untuk otomatis memotong Cake Stock sesuai mapping.
                </p>
              </CardHeader>
              <CardContent className="p-3.5 pt-1 space-y-4">
                <div className="space-y-1.5">
                  <span className="text-xs font-semibold text-[var(--ledger-ink)] block">1. Pilih Rasa Custom</span>
                  <div className="flex flex-wrap gap-2">
                    {(catalog?.custom_flavors || ["Double Choco", "Vanilla Fruit", "Red Velvet", "Mocca"]).map(
                      (fl) => {
                        const active = customFlavor === fl;
                        return (
                          <button
                            key={fl}
                            type="button"
                            onClick={() => setCustomFlavor(fl)}
                            className={`min-h-[44px] rounded-lg border px-3 text-xs font-semibold transition-colors ${
                              active
                                ? "border-blue-600 bg-blue-600 text-white"
                                : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]"
                            }`}
                          >
                            {fl}
                          </button>
                        );
                      }
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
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
                          className={`min-h-[44px] rounded-lg border px-3 text-xs font-semibold transition-colors ${
                            active
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]"
                          }`}
                        >
                          {sz}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {!customMappingMatch ? (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-800 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      Kombinasi {customFlavor} ({customSize}) belum memiliki mapping otomatis ke Cake Stock (sistem tetap memakai fallback jika tersedia).
                    </span>
                  </div>
                ) : (
                  <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-[11px] text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800">
                    Memotong otomatis {customMappingMatch.qty_per_unit}x{" "}
                    <strong>{customMappingMatch.base_menu_name}</strong>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div className="space-y-1">
                    <label htmlFor="custom-good-qty" className="text-[11px] font-semibold block">
                      Qty Bagus
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setCustomQtyGood((q) => Math.max(0, q - 1))}
                        aria-label="Kurangi qty custom bagus"
                        className="h-11 w-11 p-0"
                      >
                        <Minus className="w-4 h-4" />
                      </Button>
                      <Input
                        id="custom-good-qty"
                        type="number"
                        min={0}
                        value={customQtyGood}
                        onChange={(e) => setCustomQtyGood(Math.max(0, Number(e.target.value) || 0))}
                        className="h-11 text-center font-bold tabular-nums"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setCustomQtyGood((q) => q + 1)}
                        aria-label="Tambah qty custom bagus"
                        className="h-11 w-11 p-0"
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
                      min={0}
                      value={customQtyReject}
                      onChange={(e) => setCustomQtyReject(Math.max(0, Number(e.target.value) || 0))}
                      className="h-11 text-center font-semibold tabular-nums"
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
                      className="h-11 w-full rounded-md border border-input bg-background px-2.5 text-xs disabled:opacity-50"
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
                  className="h-11 w-full sm:w-auto px-5 text-xs font-semibold gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Tambahkan Custom Cake ke Antrean</span>
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardContent className="p-3.5 space-y-3">
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-[var(--ledger-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <Input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={`Cari produk di ${getStreamLabel(activeStream)}...`}
                      className="h-11 pl-9 text-xs"
                    />
                  </div>
                  {(activeStream === "cake_stock" || activeStream === "cake_ready") && (
                    <div className="flex flex-wrap gap-1.5">
                      {["all", ...CAKE_BASE_FLAVORS].map((fl) => (
                        <Button
                          key={fl}
                          type="button"
                          variant={flavorFilter === fl ? "default" : "outline"}
                          size="sm"
                          onClick={() => setFlavorFilter(fl)}
                          className="h-11 px-3 text-xs"
                        >
                          {fl === "all" ? "Semua Rasa" : fl}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>

                {catalogLoading ? (
                  <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
                    <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                    <span>Memuat katalog produksi...</span>
                  </div>
                ) : catalogError ? (
                  <div className="py-10 text-center space-y-2 text-xs">
                    <AlertCircle className="w-6 h-6 text-rose-600 mx-auto" />
                    <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat katalog produksi.</p>
                    <Button type="button" variant="outline" size="sm" onClick={() => refetchCatalog()}>
                      Coba Lagi
                    </Button>
                  </div>
                ) : filteredCatalogItems.length === 0 ? (
                  <div className="py-10 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] text-xs text-[var(--ledger-muted)] space-y-1">
                    <p className="font-semibold text-[var(--ledger-ink)]">Tidak ada item ditemukan.</p>
                    <p>Coba kata kunci lain atau jalankan Sinkronkan Katalog di Menu Katalog Produk.</p>
                  </div>
                ) : (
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
                          className={`rounded-xl border p-3 space-y-2.5 transition-colors ${
                            qtyGood > 0 || qtyReject > 0
                              ? "border-blue-500 bg-blue-50/40 dark:bg-blue-950/30"
                              : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/40"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[var(--ledger-ink)] leading-snug">
                                {item.name}
                              </div>
                              <div className="text-[11px] text-[var(--ledger-muted)] truncate">
                                {item.category}
                                {item.cake_size ? ` | ${item.cake_size}` : ""}
                              </div>
                            </div>
                            <Button
                              type="button"
                              variant={showRejectPanel ? "destructive" : "outline"}
                              size="sm"
                              onClick={() =>
                                setOpenRejectKey((cur) => (cur === key ? null : key))
                              }
                              className="h-9 px-2.5 text-[11px] shrink-0"
                            >
                              {qtyReject > 0 ? `Reject: ${formatQty(qtyReject)}` : "+ Reject"}
                            </Button>
                          </div>

                          {/* Stepper Controls (>=44px touch targets) */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => upsertDraftDelta(payloadMeta, -1)}
                              aria-label={`Kurangi ${item.name}`}
                              className="h-11 w-11 p-0"
                            >
                              <Minus className="w-4 h-4" />
                            </Button>
                            <Input
                              type="number"
                              min={0}
                              step="1"
                              aria-label={`Qty bagus ${item.name}`}
                              value={qtyGood === 0 ? "" : qtyGood}
                              placeholder="0"
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value) || 0);
                                setDraftExact(payloadMeta, { qty_good: val });
                              }}
                              className="h-11 w-20 text-center text-sm font-bold tabular-nums bg-[var(--ledger-surface)]"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => upsertDraftDelta(payloadMeta, 1)}
                              aria-label={`Tambah 1 ${item.name}`}
                              className="h-11 w-11 p-0"
                            >
                              <Plus className="w-4 h-4" />
                            </Button>

                            {(activeStream === "batch_pastry" || activeStream === "cake_stock") && (
                              <>
                                {[5, 10, 20].map((inc) => (
                                  <Button
                                    key={inc}
                                    type="button"
                                    variant="secondary"
                                    onClick={() => upsertDraftDelta(payloadMeta, inc)}
                                    className="h-11 px-2.5 text-xs font-semibold tabular-nums"
                                  >
                                    +{inc}
                                  </Button>
                                ))}
                              </>
                            )}
                          </div>

                          {showRejectPanel && (
                            <div className="pt-2 border-t border-[color:var(--ledger-hairline)] grid grid-cols-12 gap-2 items-center">
                              <div className="col-span-4">
                                <Input
                                  type="number"
                                  min={0}
                                  aria-label={`Qty reject ${item.name}`}
                                  value={qtyReject === 0 ? "" : qtyReject}
                                  placeholder="Reject"
                                  onChange={(e) =>
                                    setDraftExact(payloadMeta, {
                                      qty_reject: Math.max(0, Number(e.target.value) || 0),
                                    })
                                  }
                                  className="h-10 text-xs tabular-nums bg-[var(--ledger-surface)]"
                                />
                              </div>
                              <div className="col-span-8">
                                <select
                                  aria-label={`Alasan reject ${item.name}`}
                                  value={draft?.reject_reason || REJECT_REASONS[0]}
                                  onChange={(e) =>
                                    setDraftExact(payloadMeta, { reject_reason: e.target.value })
                                  }
                                  className="h-10 w-full rounded-md border border-input bg-background px-2 text-xs"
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
              </CardContent>
            </Card>
          )}
        </div>

        {/* Sticky Draft Queue Sidebar */}
        <div className="xl:col-span-4 xl:sticky xl:top-20">
          <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
            <CardHeader className="p-3.5 pb-2 border-b border-[color:var(--ledger-hairline)]">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm font-bold text-[var(--ledger-ink)]">
                  Antrean Simpan ({draftList.length})
                </CardTitle>
                {draftList.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setDraftMap({})}
                    className="h-8 px-2 text-xs text-rose-700 dark:text-rose-300"
                  >
                    Kosongkan
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="p-3.5 space-y-3">
              {draftList.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--ledger-muted)] space-y-1">
                  <p className="font-semibold text-[var(--ledger-ink)]">Belum ada item di antrean.</p>
                  <p>Ketuk + pada produk di sebelah kiri atau gunakan Salin Pola Kemarin / AI Smart Paste.</p>
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto divide-y divide-[color:var(--ledger-hairline)]">
                  {draftList.map((d) => (
                    <div key={d.key} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--ledger-ink)] truncate">
                          {d.product_name_snapshot}
                        </div>
                        <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums">
                          {getStreamLabel(d.stream_type)}
                          {d.size_label ? ` | ${d.size_label}` : ""}
                          {" | "}Bagus {formatQty(d.qty_good)}
                          {d.qty_reject > 0 ? `, Reject ${formatQty(d.qty_reject)} (${d.reject_reason || "Lainnya"})` : ""}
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
                        className="h-9 w-9 p-0 text-[var(--ledger-muted)] hover:text-rose-600 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1">
                <label htmlFor="prod-batch-notes" className="text-[11px] font-semibold text-[var(--ledger-muted)] block">
                  Catatan Shift / Batch (Opsional)
                </label>
                <Input
                  id="prod-batch-notes"
                  value={batchNotes}
                  onChange={(e) => setBatchNotes(e.target.value)}
                  placeholder="Contoh: Shift pagi / tambahan weekend"
                  className="h-10 text-xs"
                />
              </div>

              <Button
                type="button"
                disabled={draftList.length === 0 || submitBatchMutation.isPending}
                onClick={() => submitBatchMutation.mutate()}
                className="h-11 w-full text-xs font-bold gap-1.5"
              >
                {submitBatchMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                <span>Simpan Batch Produksi ({formatQty(totalDraftGood)} Bagus)</span>
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* History Log Table */}
      <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
        <CardHeader className="p-3.5 pb-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <CardTitle className="text-sm font-bold text-[var(--ledger-ink)]">
                Log Catatan Produksi Tersimpan
              </CardTitle>
              <p className="text-[11px] text-[var(--ledger-muted)]">
                Menampilkan riwayat entri per tanggal. Staf dapur dapat mengoreksi/menghapus entri hari ini.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="date"
                aria-label="Filter tanggal log produksi"
                value={logDateFilter}
                onChange={(e) => setLogDateFilter(e.target.value)}
                className="h-10 text-xs w-40"
              />
              <select
                aria-label="Filter stream log produksi"
                value={logStreamFilter}
                onChange={(e) => setLogStreamFilter(e.target.value)}
                className="h-10 rounded-md border border-input bg-background px-2.5 text-xs"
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
                size="sm"
                onClick={() => setOnlyRejectLog((v) => !v)}
                className="h-10 px-3 text-xs"
              >
                Hanya Reject
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-3.5 pt-1">
          {logsLoading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Memuat log produksi...</span>
            </div>
          ) : logsError ? (
            <div className="py-8 text-center space-y-2 text-xs">
              <AlertCircle className="w-5 h-5 text-rose-600 mx-auto" />
              <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat log produksi.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => refetchLogs()}>
                Coba Lagi
              </Button>
            </div>
          ) : logEntries.length === 0 ? (
            <div className="py-8 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] text-xs text-[var(--ledger-muted)]">
              Belum ada catatan produksi untuk tanggal {logDateFilter || "terpilih"}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                    <th className="py-2 pr-3 text-left font-semibold">Tanggal &amp; Stream</th>
                    <th className="py-2 px-2 text-left font-semibold">Produk</th>
                    <th className="py-2 px-2 text-right font-semibold">Bagus</th>
                    <th className="py-2 px-2 text-right font-semibold">Reject</th>
                    <th className="py-2 px-2 text-left font-semibold">Status Stok</th>
                    <th className="py-2 pl-2 text-right font-semibold">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                  {logEntries.map((entry) => {
                    const rowEditable = canEditPastDates || entry.production_date === todayIso;
                    return (
                      <tr key={entry.id} className="hover:bg-[var(--ledger-recessed)]/50">
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <div className="font-medium text-[var(--ledger-ink)]">{entry.production_date}</div>
                          <div className="text-[10px] text-[var(--ledger-muted)]">
                            {getStreamLabel(entry.stream_type)}
                          </div>
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="font-semibold text-[var(--ledger-ink)]">
                            {entry.product_name_snapshot}
                          </div>
                          {(entry.flavor || entry.size_label) && (
                            <div className="text-[11px] text-[var(--ledger-muted)]">
                              {[entry.flavor, entry.size_label].filter(Boolean).join(" | ")}
                            </div>
                          )}
                          {entry.reject_reason && entry.qty_reject > 0 && (
                            <div className="text-[11px] text-rose-700 dark:text-rose-300">
                              Reject: {entry.reject_reason}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right font-bold text-emerald-800 dark:text-emerald-200">
                          {formatQty(entry.qty_good)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-semibold text-rose-700 dark:text-rose-300">
                          {formatQty(entry.qty_reject)}
                        </td>
                        <td className="py-2.5 px-2">
                          {entry.is_stock_deficit ? (
                            <Badge className="gap-1 bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-950/60 dark:text-rose-200">
                              <AlertTriangle className="w-3 h-3" />
                              <span>Defisit Base</span>
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] text-[var(--ledger-muted)]">
                              Normal
                            </Badge>
                          )}
                        </td>
                        <td className="py-2.5 pl-2 text-right">
                          {rowEditable ? (
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => openEditModal(entry)}
                                aria-label={`Edit entri ${entry.product_name_snapshot}`}
                                className="h-9 w-9 p-0 text-[var(--ledger-muted)] hover:text-blue-600"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={deleteEntryMutation.isPending}
                                onClick={() => deleteEntryMutation.mutate(entry.id)}
                                aria-label={`Hapus entri ${entry.product_name_snapshot}`}
                                className="h-9 w-9 p-0 text-[var(--ledger-muted)] hover:text-rose-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          ) : (
                            <span className="text-[10px] text-[var(--ledger-muted)]">Terkunci</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Edit Production Entry Dialog */}
      <Dialog
        open={!!editingEntry}
        onOpenChange={(o) => {
          if (!o) prodEditCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-[var(--ledger-ink)]">
              Edit Catatan Produksi
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--ledger-muted)]">
              {editingEntry?.product_name_snapshot} ({editingEntry?.production_date}). Perubahan otomatis menghitung ulang saldo Cake Stock.
            </DialogDescription>
          </DialogHeader>
          <form
            noValidate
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
                  min={0}
                  step="0.5"
                  value={editGood}
                  onChange={(e) => setEditGood(e.target.value)}
                  className="h-11 text-sm font-bold tabular-nums"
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
                  min={0}
                  step="0.5"
                  value={editReject}
                  onChange={(e) => setEditReject(e.target.value)}
                  className="h-11 text-sm font-semibold tabular-nums"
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
                  className="h-10 w-full rounded-md border border-input bg-background px-2.5 text-xs"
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
                  className="h-10 text-xs"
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
                className="h-10 text-xs"
              />
            </div>

            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={prodEditCloseGuard.requestClose}
                className="min-h-[44px] sm:min-h-[38px] text-xs"
              >
                Batal
              </Button>
              <Button type="submit" disabled={updateEntryMutation.isPending} className="min-h-[44px] sm:min-h-[38px] text-xs font-semibold">
                {updateEntryMutation.isPending && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                Simpan Perubahan
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DirtyCloseConfirmDialog
        open={prodEditCloseGuard.confirmOpen}
        onOpenChange={prodEditCloseGuard.setConfirmOpen}
        onConfirmDiscard={prodEditCloseGuard.confirmDiscard}
        onCancel={prodEditCloseGuard.cancelDiscard}
      />
    </div>
  );
};
