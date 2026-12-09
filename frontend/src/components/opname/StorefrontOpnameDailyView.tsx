import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getDailyStorefrontOpname, submitDailyStorefrontOpname } from "@/lib/api";
import { formatDateId, formatDateTimeId } from "@/lib/formatters";
import type {
  StorefrontOpnameDailyResponse,
  StorefrontOpnameLineItem,
  StorefrontOpnameSubmitLineInput,
} from "@/types";
import {
  RETURN_REASON_CHIPS,
  clearOpnameDraft,
  extractOpnameErrorMessage,
  formatOpnameQty,
  getStorefrontCategoryTheme,
  getTodayIsoLocal,
  hasMeaningfulOpnameDraft,
  isExtremeVariance,
  readOpnameDraft,
  shiftIsoDate,
  writeOpnameDraft,
  type OpnameDraftLinePatch,
  type OpnameLocalDraft,
} from "./opnameUtils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QtyStepperInput } from "@/components/ui/qty-stepper";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertOctagon,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleDashed,
  EyeOff,
  Loader2,
  Lock,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldAlert,
  UserCheck,
  X,
} from "lucide-react";

interface StorefrontOpnameDailyViewProps {
  opnameDate: string;
  onChangeDate: (nextDate: string) => void;
  canEditPastDates: boolean;
  defaultActorName: string;
}

interface ComputedOpnameRow {
  base: StorefrontOpnameLineItem;
  opening_qty: number;
  in_qty: number;
  return_qty: number;
  return_reason: string;
  out_qty: number;
  expected_qty: number;
  closing_physical_qty: number | null;
  variance_qty: number;
  is_counted: boolean;
  is_anomaly: boolean;
  is_anomaly_confirmed: boolean;
  notes: string;
  has_activity: boolean;
}

export const StorefrontOpnameDailyView: React.FC<StorefrontOpnameDailyViewProps> = ({
  opnameDate,
  onChangeDate,
  canEditPastDates,
  defaultActorName,
}) => {
  const queryClient = useQueryClient();
  const todayIso = useMemo(() => getTodayIsoLocal(), []);

  // Filter & UI toggles
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [hideZeroStock, setHideZeroStock] = useState<boolean>(false);
  const [onlyUncounted, setOnlyUncounted] = useState<boolean>(false);
  const [isShiftDrawerOpen, setIsShiftDrawerOpen] = useState<boolean>(false);
  const [expandedInReturn, setExpandedInReturn] = useState<Record<number, boolean>>({});
  const [showUncountedIds, setShowUncountedIds] = useState<Set<number>>(new Set());

  // Editable draft state for current date
  const [performedBy, setPerformedBy] = useState<string>(defaultActorName);
  const [sessionNotes, setSessionNotes] = useState<string>("");
  const [draftLines, setDraftLines] = useState<Record<number, OpnameDraftLinePatch>>({});
  const [pendingLocalDraft, setPendingLocalDraft] = useState<OpnameLocalDraft | null>(null);
  const [isAnomalyDialogOpen, setIsAnomalyDialogOpen] = useState<boolean>(false);
  const [isResetDialogOpen, setIsResetDialogOpen] = useState<boolean>(false);
  const hydratedKeyRef = useRef<string | null>(null);
  const isDirtyRef = useRef<boolean>(false);

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery<StorefrontOpnameDailyResponse>({
    queryKey: ["storefront-opname-daily", opnameDate],
    queryFn: () => getDailyStorefrontOpname(opnameDate),
  });

  // Kunci sesi sesuai aturan role & sequence lock backend
  const isReadOnly = useMemo(() => {
    if (!data) return false;
    if (data.blocked_by_newer_date) return true;
    if (data.session?.status === "locked") return true;
    if (!canEditPastDates && data.opname_date !== todayIso) return true;
    if (!canEditPastDates && data.session?.status === "submitted") return true;
    return false;
  }, [data, canEditPastDates, todayIso]);

  // Segera bersihkan state form lokal setiap kali tanggal aktif berpindah
  useEffect(() => {
    hydratedKeyRef.current = null;
    isDirtyRef.current = false;
    setDraftLines({});
    setExpandedInReturn({});
    setShowUncountedIds(new Set());
    setPendingLocalDraft(null);
    setPerformedBy(defaultActorName);
    setSessionNotes("");
    setOnlyUncounted(false);
    setIsResetDialogOpen(false);
  }, [opnameDate, defaultActorName]);

  // Hydrate state from server response when date, session revision, or production sync changes
  useEffect(() => {
    if (!data || data.opname_date !== opnameDate) return;
    const hydrationKey = `${data.opname_date}::${data.session?.id || 0}::${data.session?.status || "none"}::${data.session?.submitted_at || "none"}::${data.lines.length}::${data.summary.total_in}`;
    if (hydratedKeyRef.current === hydrationKey) return;

    const initialMap: Record<number, OpnameDraftLinePatch> = {};
    const autoExpanded: Record<number, boolean> = {};
    for (const ln of data.lines) {
      initialMap[ln.sku_id] = {
        ...(!ln.has_prior_closing ? { opening_qty: ln.opening_qty } : {}),
        in_qty: ln.in_qty,
        return_qty: ln.return_qty,
        return_reason: ln.return_reason || "",
        out_qty: ln.out_qty,
        closing_physical_qty: ln.closing_physical_qty,
        is_anomaly_confirmed: ln.is_anomaly_confirmed,
        notes: ln.notes || "",
      };
      if (ln.in_qty > 0 || ln.return_qty > 0 || ln.return_reason || ln.notes) {
        autoExpanded[ln.sku_id] = true;
      }
    }

    setDraftLines(initialMap);
    setExpandedInReturn(autoExpanded);
    setPerformedBy(data.session?.performed_by || defaultActorName);
    setSessionNotes(data.session?.notes || "");
    setShowUncountedIds(new Set());
    isDirtyRef.current = false;
    hydratedKeyRef.current = hydrationKey;

    const localBackup = readOpnameDraft(data.opname_date);
    if (hasMeaningfulOpnameDraft(localBackup) && !data.blocked_by_newer_date) {
      setPendingLocalDraft(localBackup);
    } else {
      setPendingLocalDraft(null);
    }
  }, [data, opnameDate, defaultActorName]);

  // Persist local draft safely during active mobile counting
  useEffect(() => {
    if (!data || isReadOnly || !isDirtyRef.current) return;
    writeOpnameDraft({
      opname_date: data.opname_date,
      updated_at: new Date().toISOString(),
      performed_by: performedBy,
      notes: sessionNotes,
      lines: draftLines,
    });
  }, [data, isReadOnly, performedBy, sessionNotes, draftLines]);

  const handleRestoreDraft = () => {
    if (!pendingLocalDraft) return;
    setDraftLines((prev) => {
      const merged = { ...prev };
      for (const [skuIdStr, patch] of Object.entries(pendingLocalDraft.lines)) {
        const skuId = Number(skuIdStr);
        if (merged[skuId]) {
          merged[skuId] = {
            ...merged[skuId],
            ...patch,
            // Masuk (in_qty) selalu mengikuti data produksi terbaru dari server
            in_qty: merged[skuId].in_qty,
          };
        }
      }
      return merged;
    });
    if (pendingLocalDraft.performed_by) setPerformedBy(pendingLocalDraft.performed_by);
    if (pendingLocalDraft.notes) setSessionNotes(pendingLocalDraft.notes);
    setPendingLocalDraft(null);
    isDirtyRef.current = true;
    toast.success("Draft lokal dipulihkan.");
  };

  const handleDiscardDraft = () => {
    clearOpnameDraft(opnameDate);
    setPendingLocalDraft(null);
    toast.info("Draft lokal dihapus.");
  };

  const patchLine = useCallback(
    (skuId: number, updates: Partial<OpnameDraftLinePatch>) => {
      if (isReadOnly) return;
      isDirtyRef.current = true;
      setShowUncountedIds((prev) => {
        if (!prev.has(skuId)) return prev;
        const next = new Set(prev);
        next.delete(skuId);
        return next;
      });
      setDraftLines((prev) => {
        const current = prev[skuId] || {
          in_qty: 0,
          return_qty: 0,
          return_reason: "",
          out_qty: 0,
          closing_physical_qty: null,
          is_anomaly_confirmed: false,
          notes: "",
        };
        const merged = { ...current, ...updates };
        if (
          updates.is_anomaly_confirmed === undefined &&
          (updates.closing_physical_qty !== undefined ||
            updates.in_qty !== undefined ||
            updates.return_qty !== undefined ||
            updates.out_qty !== undefined ||
            updates.opening_qty !== undefined)
        ) {
          merged.is_anomaly_confirmed = false;
        }
        return { ...prev, [skuId]: merged };
      });
    },
    [isReadOnly]
  );

  const computedRows: ComputedOpnameRow[] = useMemo(() => {
    if (!data || data.opname_date !== opnameDate) return [];
    return data.lines.map((ln) => {
      const patch = draftLines[ln.sku_id];
      const opening =
        !ln.has_prior_closing && patch?.opening_qty !== undefined ? patch.opening_qty : ln.opening_qty;
      const inQty = ln.in_qty;
      const returnQty = patch ? patch.return_qty : ln.return_qty;
      const returnReason = patch ? patch.return_reason : ln.return_reason || "";
      const outQty = patch ? patch.out_qty : ln.out_qty;
      const closingQty = patch ? patch.closing_physical_qty : ln.closing_physical_qty;
      const expectedQty = Math.round((opening + inQty - returnQty - outQty) * 100) / 100;
      const varianceQty =
        closingQty !== null ? Math.round((closingQty - expectedQty) * 100) / 100 : 0;
      const isAnomaly = closingQty !== null && isExtremeVariance(expectedQty, varianceQty);
      const isAnomalyConfirmed = patch ? patch.is_anomaly_confirmed : ln.is_anomaly_confirmed;
      const notes = patch ? patch.notes : ln.notes || "";
      const hasActivity = opening > 0 || inQty > 0 || returnQty > 0 || outQty > 0;

      return {
        base: ln,
        opening_qty: opening,
        in_qty: inQty,
        return_qty: returnQty,
        return_reason: returnReason,
        out_qty: outQty,
        expected_qty: expectedQty,
        closing_physical_qty: closingQty,
        variance_qty: varianceQty,
        is_counted: closingQty !== null,
        is_anomaly: isAnomaly,
        is_anomaly_confirmed: isAnomalyConfirmed,
        notes,
        has_activity: hasActivity,
      };
    });
  }, [data, opnameDate, draftLines]);

  const liveSummary = useMemo(() => {
    let counted = 0;
    let totalIn = 0;
    let totalReturn = 0;
    let totalOut = 0;
    let totalClosing = 0;
    let varianceItemCount = 0;
    let zeroHiddenCandidateCount = 0;
    let uncountedActiveCount = 0;

    for (const row of computedRows) {
      totalIn += row.in_qty;
      totalReturn += row.return_qty;
      totalOut += row.out_qty;
      if (row.closing_physical_qty !== null) {
        counted += 1;
        totalClosing += row.closing_physical_qty;
        if (Math.abs(row.variance_qty) > 0.0001) {
          varianceItemCount += 1;
        }
      } else if (row.has_activity) {
        uncountedActiveCount += 1;
      }
      if (!row.has_activity && (row.closing_physical_qty === null || row.closing_physical_qty === 0)) {
        zeroHiddenCandidateCount += 1;
      }
    }

    return {
      total: computedRows.length,
      counted,
      totalIn,
      totalReturn,
      totalOut,
      totalClosing,
      varianceItemCount,
      zeroHiddenCandidateCount,
      uncountedActiveCount,
      pct: computedRows.length > 0 ? Math.round((counted / computedRows.length) * 100) : 0,
    };
  }, [computedRows]);

  const categories = useMemo(() => data?.categories || [], [data?.categories]);

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of computedRows) {
      map[row.base.category] = (map[row.base.category] || 0) + 1;
    }
    return map;
  }, [computedRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return computedRows.filter((row) => {
      if (selectedCategory !== "ALL" && row.base.category !== selectedCategory) return false;
      if (onlyUncounted && row.is_counted) return false;
      if (
        hideZeroStock &&
        !row.has_activity &&
        (row.closing_physical_qty === null || row.closing_physical_qty === 0)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        row.base.name.toLowerCase().includes(q) ||
        (row.base.code || "").toLowerCase().includes(q) ||
        row.base.category.toLowerCase().includes(q)
      );
    });
  }, [computedRows, selectedCategory, onlyUncounted, hideZeroStock, searchQuery]);

  const unconfirmedExtremeRows = useMemo(
    () => computedRows.filter((r) => r.is_counted && r.is_anomaly && !r.is_anomaly_confirmed),
    [computedRows]
  );

  const submitMutation = useMutation({
    mutationFn: (payload: { forceConfirmExtreme?: boolean }) => {
      const submitLines: StorefrontOpnameSubmitLineInput[] = [];
      for (const row of computedRows) {
        if (row.closing_physical_qty === null) continue;
        submitLines.push({
          sku_id: row.base.sku_id,
          ...(!row.base.has_prior_closing ? { opening_qty: row.opening_qty } : {}),
          in_qty: row.in_qty,
          return_qty: row.return_qty,
          return_reason: row.return_reason.trim() || null,
          out_qty: row.out_qty,
          closing_physical_qty: row.closing_physical_qty,
          is_anomaly_confirmed: payload.forceConfirmExtreme
            ? row.is_anomaly || row.is_anomaly_confirmed
            : row.is_anomaly_confirmed,
          notes: row.notes.trim() || null,
        });
      }
      return submitDailyStorefrontOpname({
        opname_date: opnameDate,
        performed_by: performedBy.trim() || null,
        notes: sessionNotes.trim() || null,
        lines: submitLines,
      });
    },
    onSuccess: (res) => {
      clearOpnameDraft(opnameDate);
      setPendingLocalDraft(null);
      setIsAnomalyDialogOpen(false);
      isDirtyRef.current = false;
      hydratedKeyRef.current = null;
      queryClient.invalidateQueries({ queryKey: ["storefront-opname-daily"] });
      queryClient.invalidateQueries({ queryKey: ["storefront-opname-dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["storefront-opname-history"] });
      toast.success(
        res.telegram_sent
          ? `Opname ${formatDateId(res.opname_date)} tersimpan & ringkasan Telegram terkirim.`
          : `Opname ${formatDateId(res.opname_date)} berhasil disimpan.`
      );
    },
    onError: (err) => {
      toast.error(extractOpnameErrorMessage(err, "Gagal menyimpan opname etalase."));
    },
  });

  const handleRequestSubmit = () => {
    if (isReadOnly || submitMutation.isPending) return;

    if (liveSummary.counted === 0) {
      toast.error("Isi minimal 1 produk (Closing Fisik) sebelum menyimpan opname.");
      return;
    }

    const uncountedActive = computedRows.filter(
      (r) => r.has_activity && r.closing_physical_qty === null
    );
    if (uncountedActive.length > 0) {
      setShowUncountedIds(new Set(uncountedActive.map((r) => r.base.sku_id)));
      setSelectedCategory("ALL");
      setSearchQuery("");
      setHideZeroStock(false);
      setOnlyUncounted(true);
      const preview = uncountedActive
        .slice(0, 2)
        .map((r) => r.base.name)
        .join(", ");
      toast.error(
        `${uncountedActive.length} item aktif belum diisi closing fisiknya (${preview}${
          uncountedActive.length > 2 ? ", ..." : ""
        }).`
      );
      return;
    }

    if (unconfirmedExtremeRows.length > 0) {
      setIsAnomalyDialogOpen(true);
      return;
    }

    submitMutation.mutate({ forceConfirmExtreme: false });
  };

  const hasSavedSubmission = Boolean(data?.session && data.session.status !== "draft");
  const canResetForm = !isReadOnly && !hasSavedSubmission;
  const hasResettableValues =
    liveSummary.counted > 0 ||
    liveSummary.totalReturn > 0 ||
    liveSummary.totalOut > 0 ||
    sessionNotes.trim() !== "" ||
    Boolean(pendingLocalDraft);

  const executeResetForm = useCallback(() => {
    if (!data || isReadOnly || hasSavedSubmission) return;
    const cleanMap: Record<number, OpnameDraftLinePatch> = {};
    for (const ln of data.lines) {
      cleanMap[ln.sku_id] = {
        ...(!ln.has_prior_closing ? { opening_qty: 0 } : {}),
        in_qty: ln.in_qty,
        return_qty: 0,
        return_reason: "",
        out_qty: 0,
        closing_physical_qty: null,
        is_anomaly_confirmed: false,
        notes: "",
      };
    }
    clearOpnameDraft(data.opname_date);
    isDirtyRef.current = false;
    setDraftLines(cleanMap);
    setExpandedInReturn({});
    setShowUncountedIds(new Set());
    setPendingLocalDraft(null);
    setPerformedBy(defaultActorName);
    setSessionNotes("");
    setOnlyUncounted(false);
    setIsResetDialogOpen(false);
    toast.info(`Form opname ${formatDateId(data.opname_date)} direset.`);
  }, [data, isReadOnly, hasSavedSubmission, defaultActorName]);

  const handleRequestResetForm = () => {
    if (!canResetForm) return;
    if (liveSummary.counted > 0) {
      setIsResetDialogOpen(true);
      return;
    }
    executeResetForm();
  };

  if (isLoading && !data) {
    return (
      <div className="space-y-2.5">
        <Skeleton className="h-[74px] w-full rounded-xl" />
        <Skeleton className="h-[96px] w-full rounded-xl" />
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-2.5">
          <Skeleton className="h-[152px] w-full rounded-xl" />
          <Skeleton className="h-[152px] w-full rounded-xl" />
          <Skeleton className="h-[152px] w-full rounded-xl" />
          <Skeleton className="h-[152px] w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-sm text-[var(--signal-unpaid)]">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Gagal memuat lembar opname harian</p>
            <p className="text-xs opacity-90">
              {extractOpnameErrorMessage(error, "Periksa koneksi lalu coba lagi.")}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => refetch()}
          className="min-h-[44px] border-[var(--signal-unpaid-border)] bg-[var(--ledger-surface)]"
        >
          <RefreshCw className="w-4 h-4 mr-1.5" />
          Muat Ulang
        </Button>
      </div>
    );
  }

  const hasActiveFilter =
    hideZeroStock || onlyUncounted || searchQuery.trim() !== "" || selectedCategory !== "ALL";

  const isNextDayBlocked = !canEditPastDates && opnameDate >= todayIso;
  const sessionStatus = data.session?.status || "draft";

  return (
    <div className="space-y-2.5 sm:space-y-3 pb-24 sm:pb-20 min-w-0">
      {/* Compact Top Session & Progress Strip */}
      <section className="rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 sm:p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          {/* Date Stepper: Prev / Picker / Next + Hari Ini button */}
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <div className="inline-flex items-center rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-0.5">
              <button
                type="button"
                aria-label="Hari sebelumnya"
                onClick={() => onChangeDate(shiftIsoDate(opnameDate, -1))}
                className="ledger-press min-h-[40px] w-10 flex items-center justify-center rounded-lg text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="relative flex items-center min-w-0">
                <Calendar className="hidden sm:block w-3.5 h-3.5 text-[var(--ledger-muted)] absolute left-2 pointer-events-none" />
                <Input
                  id="opname-date-input"
                  type="date"
                  aria-label="Tanggal Opname"
                  value={opnameDate}
                  max={canEditPastDates ? undefined : todayIso}
                  onChange={(e) => {
                    if (e.target.value) {
                      onChangeDate(e.target.value);
                    }
                  }}
                  className="border-0 shadow-none bg-transparent px-1.5 sm:pl-7 sm:pr-1.5 h-10 w-[124px] sm:w-[152px] text-xs sm:text-sm font-semibold tabular-nums focus-visible:ring-1"
                />
              </div>

              <button
                type="button"
                aria-label="Hari berikutnya"
                disabled={isNextDayBlocked}
                onClick={() => onChangeDate(shiftIsoDate(opnameDate, 1))}
                className="ledger-press min-h-[40px] w-10 flex items-center justify-center rounded-lg text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)] disabled:opacity-35 disabled:pointer-events-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {opnameDate !== todayIso && (
              <button
                type="button"
                onClick={() => onChangeDate(todayIso)}
                className="ledger-press min-h-[44px] px-2.5 rounded-xl border border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] text-xs font-semibold inline-flex items-center gap-1 hover:opacity-90 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)] shrink-0"
              >
                <Calendar className="w-3.5 h-3.5 shrink-0" />
                <span>Hari Ini</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 ml-auto flex-wrap">
            {canResetForm && hasResettableValues && (
              <button
                type="button"
                onClick={handleRequestResetForm}
                aria-label="Reset form opname yang belum disimpan"
                className="ledger-press min-h-[44px] px-2.5 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-xs font-semibold text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] inline-flex items-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>Reset Form</span>
              </button>
            )}

            {/* Session Status Pill */}
            {sessionStatus === "locked" ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-lg border whitespace-nowrap bg-[var(--ledger-recessed)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)]">
                <Lock className="w-3 h-3 shrink-0" />
                <span>Kunci</span>
              </span>
            ) : sessionStatus === "submitted" ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-lg border whitespace-nowrap bg-[var(--signal-cleared-soft)] border-[var(--signal-cleared-border)] text-[var(--signal-cleared)]">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span>Terkirim</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-lg border border-[var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-muted)] whitespace-nowrap">
                <CircleDashed className="w-3 h-3 shrink-0" />
                <span>Draft</span>
              </span>
            )}

            {/* Collapsible Shift Info Toggle (44px touch target) */}
            <button
              type="button"
              onClick={() => setIsShiftDrawerOpen((v) => !v)}
              aria-expanded={isShiftDrawerOpen}
              aria-label="Detail petugas dan catatan shift"
              className={cn(
                "ledger-press inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-xl border text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                isShiftDrawerOpen
                  ? "bg-[var(--brand-soft)] border-[var(--brand-soft-border)] text-[var(--brand-soft-ink)]"
                  : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-ink)]"
              )}
            >
              <UserCheck className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">Shift</span>
              <span className="hidden sm:inline max-w-[130px] truncate">
                {performedBy || "Petugas"}
              </span>
              {isShiftDrawerOpen ? (
                <ChevronUp className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
              )}
            </button>
          </div>
        </div>

        {/* Single-line Slim Progress + Counters (fixed numeric slots prevent CLS) */}
        <div className="flex items-center gap-2.5 text-xs">
          <div
            role="progressbar"
            aria-valuenow={liveSummary.pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Progress opname etalase"
            className="flex-1 h-2 rounded-full bg-[var(--ledger-recessed)] overflow-hidden"
          >
            <div
              className="h-full bg-[var(--brand-accent)] transition-all duration-200"
              style={{ width: `${liveSummary.pct}%` }}
            />
          </div>

          <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] tabular-nums">
            <span className="font-bold text-[var(--ledger-ink)] min-w-[5ch] text-right">
              {liveSummary.counted}/{liveSummary.total}
            </span>
            <span
              className={cn(
                "font-semibold min-w-[7ch] text-right",
                liveSummary.varianceItemCount > 0
                  ? "text-[var(--signal-dp)]"
                  : "text-[var(--signal-cleared)]"
              )}
            >
              {liveSummary.varianceItemCount} selisih
            </span>
            {isFetching && (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--ledger-muted)]" />
            )}
          </div>
        </div>

        {/* Collapsible Shift Metadata & Totals Breakdown */}
        {isShiftDrawerOpen && (
          <div className="pt-2 border-t border-[var(--ledger-hairline)] space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label
                  htmlFor="opname-actor-input"
                  className="text-[11px] font-semibold text-[var(--ledger-muted)] block"
                >
                  Petugas Opname
                </label>
                <Input
                  id="opname-actor-input"
                  value={performedBy}
                  disabled={isReadOnly}
                  onChange={(e) => {
                    isDirtyRef.current = true;
                    setPerformedBy(e.target.value);
                  }}
                  placeholder="Nama staf etalase"
                  className="h-11 rounded-xl"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="opname-notes-input"
                  className="text-[11px] font-semibold text-[var(--ledger-muted)] block"
                >
                  Catatan Shift (Opsional)
                </label>
                <Input
                  id="opname-notes-input"
                  value={sessionNotes}
                  disabled={isReadOnly}
                  onChange={(e) => {
                    isDirtyRef.current = true;
                    setSessionNotes(e.target.value);
                  }}
                  placeholder="Contoh: Shift tutup malam"
                  className="h-11 rounded-xl"
                />
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1.5 text-xs">
              <div className="rounded-lg bg-[var(--ledger-canvas)] border border-[var(--ledger-hairline)] px-2 py-1.5">
                <span className="text-[10px] text-[var(--ledger-muted)] block">Masuk</span>
                <span className="font-mono font-bold tabular-nums text-[var(--ledger-ink)]">
                  +{formatOpnameQty(liveSummary.totalIn)}
                </span>
              </div>
              <div className="rounded-lg bg-[var(--ledger-canvas)] border border-[var(--ledger-hairline)] px-2 py-1.5">
                <span className="text-[10px] text-[var(--ledger-muted)] block">Retur</span>
                <span className="font-mono font-bold tabular-nums text-[var(--signal-unpaid)]">
                  {formatOpnameQty(liveSummary.totalReturn)}
                </span>
              </div>
              <div className="rounded-lg bg-[var(--ledger-canvas)] border border-[var(--ledger-hairline)] px-2 py-1.5">
                <span className="text-[10px] text-[var(--ledger-muted)] block">Keluar</span>
                <span className="font-mono font-bold tabular-nums text-[var(--ledger-ink)]">
                  {formatOpnameQty(liveSummary.totalOut)}
                </span>
              </div>
              <div className="rounded-lg bg-[var(--ledger-canvas)] border border-[var(--ledger-hairline)] px-2 py-1.5">
                <span className="text-[10px] text-[var(--ledger-muted)] block">Closing</span>
                <span className="font-mono font-bold tabular-nums text-[var(--brand-accent-ink)]">
                  {formatOpnameQty(liveSummary.totalClosing)}
                </span>
              </div>
            </div>

            {data.session?.submitted_at && (
              <p className="text-[11px] text-[var(--ledger-muted)]">
                Terakhir disubmit: {formatDateTimeId(data.session.submitted_at)}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Banners (Blocked / Read-only / Local Draft Recovery) */}
      {data.blocked_by_newer_date && (
        <div className="rounded-xl border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] p-3 flex items-start gap-2 text-xs text-[var(--signal-dp)]">
          <Lock className="w-4 h-4 shrink-0 mt-0.5" />
          <p>
            <strong>Terkunci berurutan:</strong> Tanggal {formatDateId(data.blocked_by_newer_date)} sudah disubmit, sehingga tanggal {formatDateId(data.opname_date)} hanya bisa dilihat.
          </p>
        </div>
      )}

      {!data.blocked_by_newer_date && !canEditPastDates && data.opname_date !== todayIso && (
        <div className="rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[var(--ledger-muted)]">
          <div className="flex items-start gap-2">
            <Lock className="w-4 h-4 shrink-0 mt-0.5 text-[var(--ledger-ink)]" />
            <p>
              <strong className="text-[var(--ledger-ink)]">Mode lihat-saja:</strong> Tanggal {formatDateId(data.opname_date)} adalah data historis sehingga hanya bisa dilihat oleh Staf/Gudang.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => onChangeDate(todayIso)}
            className="min-h-[40px] px-3 text-xs font-semibold rounded-xl border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] self-start sm:self-auto shrink-0"
          >
            Kembali ke Hari Ini
          </Button>
        </div>
      )}

      {!data.blocked_by_newer_date && !canEditPastDates && data.opname_date === todayIso && data.session?.status === "submitted" && (
        <div className="rounded-xl border border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)] p-3 flex items-start gap-2 text-xs text-[var(--signal-cleared)]">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <p>
            <strong>Sudah disubmit:</strong> Mode lihat-saja aktif untuk Staf/Gudang. Hubungi Admin/Owner bila ada revisi.
          </p>
        </div>
      )}

      {pendingLocalDraft && !isReadOnly && (
        <div className="rounded-xl border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] p-2.5 sm:p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start gap-2 text-xs text-[var(--signal-dp)]">
            <Save className="w-4 h-4 shrink-0 mt-0.5" />
            <p>
              <strong>Draft lokal belum dikirim</strong> ({formatDateTimeId(pendingLocalDraft.updated_at)}). Pulihkan hitungan?
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={handleDiscardDraft}
              className="min-h-[44px] text-xs bg-[var(--ledger-surface)] border-[var(--signal-dp-border)]"
            >
              Buang
            </Button>
            <Button
              type="button"
              onClick={handleRestoreDraft}
              className="min-h-[44px] text-xs bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              Pulihkan
            </Button>
          </div>
        </div>
      )}

      {/* Compact Filter & Category Dock */}
      <section className="rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 sm:p-3 space-y-2 min-w-0">
        {/* Search + Pill Toggles in Single Compact Row */}
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-[var(--ledger-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari..."
              aria-label="Cari produk opname"
              enterKeyHint="search"
              className="pl-8 pr-9 h-11 rounded-xl bg-[var(--ledger-canvas)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Bersihkan pencarian"
                className="absolute right-0 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <button
            type="button"
            aria-pressed={hideZeroStock}
            onClick={() => setHideZeroStock((v) => !v)}
            className={cn(
              "ledger-press inline-flex items-center gap-1.5 min-h-[44px] px-2.5 rounded-xl border text-xs font-semibold shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
              hideZeroStock
                ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-ink)]"
            )}
          >
            <EyeOff className="w-3.5 h-3.5 shrink-0" />
            <span className="sm:hidden">Stok &gt; 0</span>
            <span className="hidden sm:inline">Sembunyikan stok 0</span>
          </button>

          <button
            type="button"
            aria-pressed={onlyUncounted}
            onClick={() => setOnlyUncounted((v) => !v)}
            className={cn(
              "ledger-press inline-flex items-center gap-1.5 min-h-[44px] px-2.5 rounded-xl border text-xs font-semibold shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
              onlyUncounted
                ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-ink)]"
            )}
          >
            <CircleDashed className="w-3.5 h-3.5 shrink-0" />
            <span>Belum</span>
          </button>
        </div>

        {/* Category Chips: Pan-snap track on mobile, wrapped on tablet/desktop */}
        <div className="no-scrollbar touch-pan-y snap-x snap-mandatory flex flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto sm:overflow-visible min-w-0">
          <button
            type="button"
            onClick={() => setSelectedCategory("ALL")}
            className={cn(
              "ledger-press snap-start min-h-[44px] sm:min-h-[36px] px-3 rounded-xl text-xs font-semibold shrink-0 border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
              selectedCategory === "ALL"
                ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            )}
          >
            Semua ({computedRows.length})
          </button>

          {categories.map((cat) => {
            const count = categoryCounts[cat] || 0;
            const catTheme = getStorefrontCategoryTheme(cat);
            const isSelected = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedCategory(cat)}
                className={cn(
                  "ledger-press snap-start min-h-[44px] sm:min-h-[36px] px-3 rounded-xl text-xs font-semibold shrink-0 border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                  isSelected ? catTheme.chipActiveClass : catTheme.chipIdleClass
                )}
              >
                {cat} ({count})
              </button>
            );
          })}
        </div>

        {hasActiveFilter && (
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--ledger-muted)] pt-0.5">
            <span className="truncate tabular-nums">
              Tampil <strong className="text-[var(--ledger-ink)]">{filteredRows.length}</strong>/{computedRows.length} produk
            </span>
            <button
              type="button"
              onClick={() => {
                setSelectedCategory("ALL");
                setSearchQuery("");
                setHideZeroStock(false);
                setOnlyUncounted(false);
              }}
              className="text-xs font-semibold text-[var(--brand-accent-ink)] hover:underline min-h-[44px] sm:min-h-[32px] px-2 shrink-0"
            >
              Reset Filter
            </button>
          </div>
        )}
      </section>

      {/* Responsive 3-Tier SKU Card Grid */}
      {filteredRows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-6 text-center space-y-2.5">
          <PackageCheck className="w-7 h-7 mx-auto text-[var(--ledger-muted)]" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-[var(--ledger-ink)]">
              Tidak ada produk yang cocok
            </p>
            <p className="text-xs text-[var(--ledger-muted)]">
              Matikan filter atau bersihkan kata kunci untuk menampilkan produk lain.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setSelectedCategory("ALL");
              setSearchQuery("");
              setHideZeroStock(false);
              setOnlyUncounted(false);
            }}
            className="min-h-[44px]"
          >
            Reset Filter
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-2.5">
          {filteredRows.map((row) => {
            const sku = row.base;
            const allowDec = sku.unit === "slice";
            const isExtraOpen = Boolean(expandedInReturn[sku.sku_id]);
            const needsAttention = showUncountedIds.has(sku.sku_id) && !row.is_counted;
            const matchesExpected =
              row.closing_physical_qty !== null &&
              Math.abs(row.closing_physical_qty - row.expected_qty) < 0.0001;
            const catTheme = getStorefrontCategoryTheme(sku.category);

            return (
              <article
                key={sku.sku_id}
                className={cn(
                  "rounded-xl border p-2.5 sm:p-3 space-y-2 transition-colors min-w-0",
                  catTheme.cardClass,
                  needsAttention
                    ? "border-[var(--signal-unpaid)] ring-2 ring-[var(--signal-unpaid)]"
                    : row.is_anomaly && !row.is_anomaly_confirmed
                    ? "border-[var(--signal-unpaid)] ring-1 ring-[var(--signal-unpaid)]/60"
                    : matchesExpected
                    ? "border-[var(--signal-cleared)] ring-1 ring-[var(--signal-cleared)]/35"
                    : ""
                )}
              >
                {/* Compact Header + Category Pastel Pill + Menu Name + Live Math Summary */}
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="flex-1 min-w-0 space-y-1">
                      <span
                        className={cn(
                          "inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold leading-tight max-w-full truncate",
                          catTheme.badgeClass
                        )}
                      >
                        {sku.category}
                      </span>
                      <h3
                        className={cn(
                          "text-[14px] sm:text-[15px] font-bold leading-snug break-words",
                          catTheme.titleClass
                        )}
                      >
                        {sku.name}
                      </h3>
                    </div>

                    <div className="shrink-0">
                      {!row.is_counted ? (
                        <span className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[11px] font-semibold text-[var(--ledger-muted)]">
                          <CircleDashed className="w-3 h-3 shrink-0" />
                          <span>Belum</span>
                        </span>
                      ) : row.variance_qty === 0 ? (
                        <span className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)] text-[11px] font-semibold text-[var(--signal-cleared)]">
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                          <span>Pas</span>
                        </span>
                      ) : row.is_anomaly ? (
                        <span className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-[11px] font-bold font-mono tabular-nums text-[var(--signal-unpaid)]">
                          <AlertOctagon className="w-3 h-3 shrink-0" />
                          <span>
                            {row.variance_qty > 0
                              ? `+${formatOpnameQty(row.variance_qty)}`
                              : formatOpnameQty(row.variance_qty)}
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] text-[11px] font-bold font-mono tabular-nums text-[var(--signal-dp)]">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>
                            {row.variance_qty > 0
                              ? `+${formatOpnameQty(row.variance_qty)}`
                              : formatOpnameQty(row.variance_qty)}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Single Meta & Balance Line */}
                  <div
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] min-w-0",
                      catTheme.metaClass
                    )}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 truncate">
                      <span
                        className={cn(
                          "font-semibold px-1.5 py-0.5 rounded border text-[10px] leading-none",
                          sku.unit === "slice"
                            ? "bg-[var(--signal-transfer-soft)] border-[var(--signal-transfer-border)] text-[var(--signal-transfer)]"
                            : cn("bg-[var(--ledger-surface)] text-[var(--ledger-ink)]", catTheme.borderClass)
                        )}
                      >
                        {sku.unit}
                      </span>
                      <span className="font-mono">{sku.code || `SKU-${sku.sku_id}`}</span>
                    </div>

                    <div className="font-mono tabular-nums shrink-0">
                      <span>Awal {formatOpnameQty(row.opening_qty)}</span>
                      <span className="mx-1">·</span>
                      <strong className="text-[var(--ledger-ink)] font-bold">
                        Sis {formatOpnameQty(row.expected_qty)}
                      </strong>
                    </div>
                  </div>
                </div>

                {/* Row 2: Keluar Stepper + Collapsible Masuk/Retur Button */}
                <div className="flex items-center gap-1.5 min-[375px]:gap-2 min-h-[44px] min-w-0">
                  <label
                    htmlFor={`out-${sku.sku_id}`}
                    className={cn(
                      "w-11 min-[375px]:w-[50px] shrink-0 text-xs font-semibold",
                      catTheme.metaClass
                    )}
                  >
                    Keluar
                  </label>

                  <div className="flex-1 min-w-[120px]">
                    <QtyStepperInput
                      id={`out-${sku.sku_id}`}
                      ariaLabel={`Keluar ${sku.name}`}
                      value={row.out_qty}
                      allowDecimal={allowDec}
                      disabled={isReadOnly}
                      onChange={(val) => patchLine(sku.sku_id, { out_qty: val ?? 0 })}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedInReturn((prev) => ({
                        ...prev,
                        [sku.sku_id]: !prev[sku.sku_id],
                      }))
                    }
                    aria-expanded={isExtraOpen}
                    className={cn(
                      "ledger-press min-h-[44px] w-[96px] min-[375px]:w-[108px] sm:w-[116px] shrink-0 px-1.5 min-[375px]:px-2 rounded-xl border flex items-center justify-center gap-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                      isExtraOpen
                        ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                        : row.in_qty > 0 || row.return_qty > 0
                        ? "border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] text-[var(--signal-dp)]"
                        : cn(
                            "border-dashed bg-[var(--ledger-surface)] hover:text-[var(--ledger-ink)]",
                            catTheme.borderClass,
                            catTheme.metaClass
                          )
                    )}
                  >
                    {row.in_qty > 0 || row.return_qty > 0 ? (
                      <span className="font-mono tabular-nums truncate">
                        {row.in_qty > 0 ? `+${formatOpnameQty(row.in_qty)}` : ""}
                        {row.in_qty > 0 && row.return_qty > 0 ? " " : ""}
                        {row.return_qty > 0 ? `R${formatOpnameQty(row.return_qty)}` : ""}
                      </span>
                    ) : (
                      <span>Msk / Ret</span>
                    )}
                    {isExtraOpen ? (
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    )}
                  </button>
                </div>

                {/* Row 3: Closing Stepper + 1-Tap Sesuai Button */}
                <div className="flex items-center gap-1.5 min-[375px]:gap-2 min-h-[44px] min-w-0">
                  <label
                    htmlFor={`close-${sku.sku_id}`}
                    className={cn(
                      "w-11 min-[375px]:w-[50px] shrink-0 text-xs font-bold",
                      catTheme.titleClass
                    )}
                  >
                    Closing
                  </label>

                  <div className="flex-1 min-w-[120px]">
                    <QtyStepperInput
                      id={`close-${sku.sku_id}`}
                      ariaLabel={`Closing fisik ${sku.name}`}
                      value={row.closing_physical_qty}
                      allowNull
                      allowDecimal={allowDec}
                      disabled={isReadOnly}
                      placeholder="Hitung"
                      accentTone={
                        !row.is_counted
                          ? "default"
                          : row.variance_qty === 0
                          ? "cleared"
                          : row.is_anomaly
                          ? "danger"
                          : "warning"
                      }
                      onChange={(val) => patchLine(sku.sku_id, { closing_physical_qty: val })}
                    />
                  </div>

                  <button
                    type="button"
                    disabled={isReadOnly}
                    onClick={() =>
                      patchLine(sku.sku_id, {
                        closing_physical_qty: Math.max(0, row.expected_qty),
                      })
                    }
                    className={cn(
                      "ledger-press min-h-[44px] w-[96px] min-[375px]:w-[108px] sm:w-[116px] shrink-0 px-1.5 min-[375px]:px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                      matchesExpected
                        ? "border-[var(--signal-cleared)] bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)]"
                        : "border-[var(--brand-soft-border)] bg-[var(--ledger-surface)] text-[var(--brand-soft-ink)] hover:bg-[var(--brand-soft)]"
                    )}
                  >
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate font-mono tabular-nums">
                      Sesuai ({formatOpnameQty(Math.max(0, row.expected_qty))})
                    </span>
                  </button>
                </div>

                {/* Inline warning for extreme variance */}
                {row.is_counted && row.is_anomaly && (
                  <div className="rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--signal-unpaid)] font-medium truncate">
                      Selisih besar ({row.variance_qty > 0 ? `+${formatOpnameQty(row.variance_qty)}` : formatOpnameQty(row.variance_qty)} {sku.unit})
                    </span>
                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          patchLine(sku.sku_id, {
                            is_anomaly_confirmed: !row.is_anomaly_confirmed,
                          })
                        }
                        className={cn(
                          "min-h-[44px] sm:min-h-[36px] px-2.5 rounded-lg text-[11px] font-bold border shrink-0 transition-colors",
                          row.is_anomaly_confirmed
                            ? "bg-[var(--signal-cleared-soft)] border-[var(--signal-cleared-border)] text-[var(--signal-cleared)]"
                            : "bg-[var(--ledger-surface)] border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)]"
                        )}
                      >
                        {row.is_anomaly_confirmed ? "Terkonfirmasi" : "Konfirmasi"}
                      </button>
                    )}
                  </div>
                )}

                {/* Expanded Secondary Inputs: Masuk, Retur, Saldo Awal Baru, Reset Hitungan */}
                {isExtraOpen && (
                  <div className={cn("pt-2 border-t space-y-2.5", catTheme.dividerClass)}>
                    {!sku.has_prior_closing && !isReadOnly && (
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={`open-${sku.sku_id}`}
                          className="w-[74px] shrink-0 text-xs font-semibold text-[var(--brand-accent-ink)]"
                        >
                          Saldo Awal
                        </label>
                        <div className="flex-1">
                          <QtyStepperInput
                            id={`open-${sku.sku_id}`}
                            ariaLabel={`Saldo awal ${sku.name}`}
                            value={row.opening_qty}
                            allowDecimal={allowDec}
                            disabled={isReadOnly}
                            onChange={(val) => patchLine(sku.sku_id, { opening_qty: val ?? 0 })}
                          />
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className={cn("text-[11px] font-semibold block", catTheme.titleClass)}>
                            Masuk (Dari Produksi)
                          </span>
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--signal-cleared-soft)] border border-[var(--signal-cleared-border)] text-[var(--signal-cleared)]">
                            <Lock className="w-2.5 h-2.5" />
                            Sinkron
                          </span>
                        </div>
                        <div
                          id={`in-${sku.sku_id}`}
                          aria-label={`Masuk ${sku.name} dari produksi`}
                          className={cn(
                            "min-h-[44px] px-3 rounded-xl border flex items-center justify-between bg-[var(--ledger-surface)]/80",
                            catTheme.borderClass
                          )}
                        >
                          <span className="text-sm font-bold font-mono tabular-nums text-[var(--ledger-ink)]">
                            +{formatOpnameQty(row.in_qty)} {sku.unit}
                          </span>
                          <span className={cn("text-[11px]", catTheme.metaClass)}>
                            Produksi: {formatOpnameQty(sku.production_in_qty)}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor={`ret-${sku.sku_id}`}
                          className="text-[11px] font-semibold text-[var(--signal-unpaid)] block"
                        >
                          Retur / Rusak
                        </label>
                        <QtyStepperInput
                          id={`ret-${sku.sku_id}`}
                          ariaLabel={`Retur ${sku.name}`}
                          value={row.return_qty}
                          allowDecimal={allowDec}
                          disabled={isReadOnly}
                          accentTone={row.return_qty > 0 ? "danger" : "default"}
                          onChange={(val) => patchLine(sku.sku_id, { return_qty: val ?? 0 })}
                        />
                      </div>
                    </div>

                    {row.return_qty > 0 && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`ret-reason-${sku.sku_id}`}
                          className={cn("text-[11px] font-semibold block", catTheme.titleClass)}
                        >
                          Alasan Retur
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {RETURN_REASON_CHIPS.map((reason) => (
                            <button
                              key={reason}
                              type="button"
                              disabled={isReadOnly}
                              onClick={() => patchLine(sku.sku_id, { return_reason: reason })}
                              className={cn(
                                "min-h-[40px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors",
                                row.return_reason === reason
                                  ? "bg-[var(--signal-unpaid-soft)] border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)]"
                                  : "bg-[var(--ledger-surface)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)]"
                              )}
                            >
                              {reason}
                            </button>
                          ))}
                        </div>
                        <Input
                          id={`ret-reason-${sku.sku_id}`}
                          value={row.return_reason}
                          disabled={isReadOnly}
                          onChange={(e) =>
                            patchLine(sku.sku_id, { return_reason: e.target.value })
                          }
                          placeholder="Tulis alasan spesifik..."
                          className="h-11 rounded-xl bg-[var(--ledger-surface)]"
                        />
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <Input
                        id={`notes-${sku.sku_id}`}
                        aria-label={`Catatan ${sku.name}`}
                        value={row.notes}
                        disabled={isReadOnly}
                        onChange={(e) => patchLine(sku.sku_id, { notes: e.target.value })}
                        placeholder="Catatan display / selisih..."
                        className="h-11 rounded-xl flex-1 min-w-0 bg-[var(--ledger-surface)]"
                      />

                      {row.closing_physical_qty !== null && !isReadOnly && (
                        <button
                          type="button"
                          onClick={() => patchLine(sku.sku_id, { closing_physical_qty: null })}
                          aria-label={`Kosongkan closing fisik ${sku.name}`}
                          className="min-h-[44px] px-3 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] inline-flex items-center gap-1 shrink-0"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Reset</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Slim Single-Row Sticky Bottom Submit Dock */}
      <div className="sticky bottom-2 z-20 pt-1">
        <div className="rounded-2xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]/95 backdrop-blur-md px-3 py-2 pb-safe-dock shadow-sm flex items-center justify-between gap-2.5">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-mono font-bold tabular-nums text-[var(--ledger-ink)] min-w-[5.5ch]">
                {liveSummary.counted}/{liveSummary.total}
              </span>
              <span
                className={cn(
                  "font-semibold truncate",
                  liveSummary.varianceItemCount > 0
                    ? "text-[var(--signal-dp)]"
                    : "text-[var(--signal-cleared)]"
                )}
              >
                · {liveSummary.varianceItemCount} selisih
              </span>
            </div>
            {liveSummary.uncountedActiveCount > 0 && (
              <p className="text-[11px] font-semibold text-[var(--signal-unpaid)] truncate">
                {liveSummary.uncountedActiveCount} item aktif belum dihitung
              </p>
            )}
          </div>

          <Button
            type="button"
            disabled={isReadOnly || submitMutation.isPending}
            onClick={handleRequestSubmit}
            className="ledger-press min-h-[44px] px-4 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-bold text-xs sm:text-sm shrink-0"
          >
            {/* Grid cell keeps button width constant during Saving state (zero CLS) */}
            <span className="inline-grid items-center justify-items-center">
              <span
                className={cn(
                  "col-start-1 row-start-1 inline-flex items-center gap-1.5",
                  submitMutation.isPending && "invisible"
                )}
              >
                <Send className="w-4 h-4 shrink-0" />
                <span>
                  {isReadOnly
                    ? "Lihat Saja"
                    : hasSavedSubmission
                    ? "Perbarui Opname"
                    : "Simpan Opname"}
                </span>
              </span>
              {submitMutation.isPending && (
                <span className="col-start-1 row-start-1 inline-flex items-center gap-1.5">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>Menyimpan</span>
                </span>
              )}
            </span>
          </Button>
        </div>
      </div>

      {/* Extreme Variance Confirmation Dialog */}
      <Dialog open={isAnomalyDialogOpen} onOpenChange={setIsAnomalyDialogOpen}>
        <DialogContent className="max-w-md bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold text-[var(--signal-unpaid)]">
              <ShieldAlert className="w-5 h-5 shrink-0" />
              Konfirmasi Selisih Besar
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--ledger-muted)]">
              Produk berikut memiliki selisih &ge; 5 unit dan &gt; 30% dari stok sistem. Pastikan bukan salah ketik sebelum dikirim.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[260px] overflow-y-auto space-y-2 py-1">
            {unconfirmedExtremeRows.map((row) => (
              <div
                key={`ext-${row.base.sku_id}`}
                className="rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] p-2.5 text-xs flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="font-bold text-[var(--ledger-ink)] truncate">{row.base.name}</p>
                  <p className="text-[11px] text-[var(--ledger-muted)] font-mono tabular-nums">
                    Sis: {formatOpnameQty(row.expected_qty)} · Fis:{" "}
                    {formatOpnameQty(row.closing_physical_qty)} {row.base.unit}
                  </p>
                </div>
                <span className="font-mono font-bold tabular-nums text-[var(--signal-unpaid)] shrink-0">
                  {row.variance_qty > 0
                    ? `+${formatOpnameQty(row.variance_qty)}`
                    : formatOpnameQty(row.variance_qty)}
                </span>
              </div>
            ))}
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsAnomalyDialogOpen(false)}
              className="min-h-[44px]"
            >
              Cek Ulang
            </Button>
            <Button
              type="button"
              disabled={submitMutation.isPending}
              onClick={() => submitMutation.mutate({ forceConfirmExtreme: true })}
              className="min-h-[44px] bg-[var(--signal-unpaid)] hover:opacity-90 text-white font-semibold"
            >
              {submitMutation.isPending && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
              Ya, Kirim Opname
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset Form Confirmation Dialog */}
      <Dialog open={isResetDialogOpen} onOpenChange={setIsResetDialogOpen}>
        <DialogContent className="max-w-sm bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold text-[var(--ledger-ink)]">
              <RotateCcw className="w-4 h-4 text-[var(--signal-unpaid)] shrink-0" />
              Reset Form Opname?
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--ledger-muted)]">
              {liveSummary.counted} hitungan closing dan seluruh input Masuk/Retur/Keluar pada{" "}
              {formatDateId(data.opname_date)} akan dikosongkan kembali.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsResetDialogOpen(false)}
              className="min-h-[44px]"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={executeResetForm}
              className="min-h-[44px] bg-[var(--signal-unpaid)] hover:opacity-90 text-white font-semibold"
            >
              Ya, Kosongkan Form
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
