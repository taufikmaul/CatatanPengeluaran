import React, { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getStorefrontOpnameHistory } from "@/lib/api";
import { formatDateId, formatDateTimeId } from "@/lib/formatters";
import type { StorefrontOpnameHistoryItem } from "@/types";
import { extractOpnameErrorMessage, formatOpnameQty } from "./opnameUtils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
} from "lucide-react";

interface StorefrontOpnameHistoryViewProps {
  onOpenDate: (opnameDate: string) => void;
}

export const StorefrontOpnameHistoryView: React.FC<StorefrontOpnameHistoryViewProps> = ({
  onOpenDate,
}) => {
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [onlyVariance, setOnlyVariance] = useState(false);
  const [onlyReturn, setOnlyReturn] = useState(false);
  const [showDateFilter, setShowDateFilter] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["storefront-opname-history", startDate, endDate, onlyVariance, onlyReturn],
    queryFn: () =>
      getStorefrontOpnameHistory({
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        only_variance: onlyVariance,
        only_return: onlyReturn,
        limit: 45,
      }),
    placeholderData: keepPreviousData,
  });

  const items = useMemo(() => data?.items || [], [data?.items]);

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  if (isLoading && !data) {
    return (
      <div className="space-y-2.5">
        <Skeleton className="h-[62px] w-full rounded-xl" />
        <Skeleton className="h-[132px] w-full rounded-xl" />
        <Skeleton className="h-[132px] w-full rounded-xl" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-sm text-[var(--signal-unpaid)]">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Gagal memuat riwayat opname</p>
            <p className="text-xs opacity-90">
              {extractOpnameErrorMessage(error, "Periksa koneksi lalu muat ulang.")}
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
          Coba Lagi
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {/* Compact Filter Strip */}
      <div className="rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 sm:p-3 space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={onlyVariance}
            onClick={() => setOnlyVariance((v) => !v)}
            className={cn(
              "ledger-press inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3 rounded-xl border text-xs font-semibold transition-colors",
              onlyVariance
                ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-ink)]"
            )}
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Ada Selisih</span>
          </button>

          <button
            type="button"
            aria-pressed={onlyReturn}
            onClick={() => setOnlyReturn((v) => !v)}
            className={cn(
              "ledger-press inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3 rounded-xl border text-xs font-semibold transition-colors",
              onlyReturn
                ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-ink)]"
            )}
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>Ada Retur</span>
          </button>

          <button
            type="button"
            aria-expanded={showDateFilter}
            onClick={() => setShowDateFilter((v) => !v)}
            className={cn(
              "ledger-press inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3 rounded-xl border text-xs font-semibold ml-auto transition-colors",
              showDateFilter || startDate || endDate
                ? "bg-[var(--brand-soft)] border-[var(--brand-soft-border)] text-[var(--brand-soft-ink)]"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)]"
            )}
          >
            <CalendarRange className="w-3.5 h-3.5 shrink-0" />
            <span>Rentang Tanggal</span>
            {showDateFilter ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {showDateFilter && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 border-t border-[var(--ledger-hairline)]">
            <div className="space-y-1">
              <label htmlFor="hist-start" className="text-[11px] font-semibold text-[var(--ledger-muted)]">
                Dari Tanggal
              </label>
              <Input
                id="hist-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="h-11 rounded-xl"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="hist-end" className="text-[11px] font-semibold text-[var(--ledger-muted)]">
                Sampai Tanggal
              </label>
              <Input
                id="hist-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="h-11 rounded-xl"
              />
            </div>
          </div>
        )}
      </div>

      {/* Empty State */}
      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-6 text-center space-y-2.5">
          <History className="w-7 h-7 mx-auto text-[var(--ledger-muted)]" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-[var(--ledger-ink)]">Belum ada sesi opname</p>
            <p className="text-xs text-[var(--ledger-muted)]">
              Riwayat akan muncul setelah opname harian disubmit.
            </p>
          </div>
          {(startDate || endDate || onlyVariance || onlyReturn) && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setStartDate("");
                setEndDate("");
                setOnlyVariance(false);
                setOnlyReturn(false);
              }}
              className="min-h-[44px]"
            >
              Reset Filter
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-2.5">
          {items.map((session: StorefrontOpnameHistoryItem) => {
            const isExpanded = Boolean(expandedIds[session.id]);
            const hasDetails =
              session.variance_items.length > 0 || session.return_items.length > 0 || Boolean(session.notes);
            const isLocked = session.status === "locked";
            const hasVariance = session.variance_count > 0 || session.total_variance !== 0;

            return (
              <article
                key={session.id}
                className="rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3 space-y-2.5"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-sm font-bold text-[var(--ledger-ink)]">
                        <Calendar className="w-3.5 h-3.5 text-[var(--brand-accent-ink)] shrink-0" />
                        {formatDateId(session.opname_date, true)}
                      </span>

                      <span
                        className={cn(
                          "inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded-md border",
                          isLocked
                            ? "bg-[var(--ledger-recessed)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)]"
                            : "bg-[var(--signal-cleared-soft)] border-[var(--signal-cleared-border)] text-[var(--signal-cleared)]"
                        )}
                      >
                        {isLocked ? <Lock className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                        {isLocked ? "Terkunci" : "Terkirim"}
                      </span>

                      {hasVariance ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded-md border bg-[var(--signal-dp-soft)] border-[var(--signal-dp-border)] text-[var(--signal-dp)]">
                          <AlertTriangle className="w-3 h-3" />
                          {session.variance_count} selisih
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded-md border bg-[var(--signal-cleared-soft)] border-[var(--signal-cleared-border)] text-[var(--signal-cleared)]">
                          <CheckCircle2 className="w-3 h-3" />
                          Pas
                        </span>
                      )}

                      {session.return_count > 0 && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded-md border bg-[var(--signal-unpaid-soft)] border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)]">
                          <RotateCcw className="w-3 h-3" />
                          {session.return_count} retur
                        </span>
                      )}
                    </div>

                    <p className="text-[11px] text-[var(--ledger-muted)] truncate">
                      {session.performed_by || session.actor || "-"}
                      {session.submitted_at ? ` · ${formatDateTimeId(session.submitted_at)}` : ""}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {hasDetails && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => toggleExpand(session.id)}
                        className="min-h-[44px] sm:min-h-[38px] px-2.5 text-xs font-semibold rounded-xl flex-1 sm:flex-none"
                      >
                        {isExpanded ? (
                          <>
                            <ChevronUp className="w-4 h-4 mr-1" />
                            Tutup
                          </>
                        ) : (
                          <>
                            <ChevronDown className="w-4 h-4 mr-1" />
                            Rincian
                          </>
                        )}
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => onOpenDate(session.opname_date)}
                      className="min-h-[44px] sm:min-h-[38px] px-2.5 text-xs font-semibold rounded-xl border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] flex-1 sm:flex-none"
                    >
                      <span>Buka</span>
                      <ArrowUpRight className="w-4 h-4 ml-1" />
                    </Button>
                  </div>
                </div>

                {/* Compact Metrics Strip */}
                <div className="grid grid-cols-5 gap-1.5 rounded-xl bg-[var(--ledger-canvas)] border border-[var(--ledger-hairline)] p-2 text-center text-xs">
                  <div>
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Item</span>
                    <span className="font-mono font-bold tabular-nums text-[var(--ledger-ink)]">
                      {session.total_items}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Masuk</span>
                    <span className="font-mono font-bold tabular-nums text-[var(--ledger-ink)]">
                      +{formatOpnameQty(session.total_in)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Retur</span>
                    <span className="font-mono font-bold tabular-nums text-[var(--signal-unpaid)]">
                      {formatOpnameQty(session.total_return)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Keluar</span>
                    <span className="font-mono font-bold tabular-nums text-[var(--ledger-ink)]">
                      {formatOpnameQty(session.total_out)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Closing</span>
                    <span className="font-mono font-bold tabular-nums text-[var(--brand-accent-ink)]">
                      {formatOpnameQty(session.total_closing)}
                    </span>
                  </div>
                </div>

                {/* Expanded breakdown */}
                {isExpanded && (
                  <div className="space-y-2.5 pt-1.5 border-t border-[var(--ledger-hairline)]">
                    {session.notes && (
                      <p className="text-xs text-[var(--ledger-muted)]">
                        Catatan: <span className="text-[var(--ledger-ink)]">{session.notes}</span>
                      </p>
                    )}

                    {session.variance_items.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-[var(--signal-dp)]">
                          Selisih ({session.variance_items.length})
                        </p>
                        <div className="space-y-1.5">
                          {session.variance_items.map((item) => (
                            <div
                              key={`var-${session.id}-${item.sku_id}`}
                              className="rounded-lg border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] px-2.5 py-1.5 text-xs flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-semibold text-[var(--ledger-ink)] truncate">{item.name}</p>
                                <p className="text-[11px] text-[var(--ledger-muted)] font-mono tabular-nums">
                                  Sis {formatOpnameQty(item.expected_qty)} · Fis {formatOpnameQty(item.closing_physical_qty)} {item.unit}
                                </p>
                              </div>
                              <span className="font-mono font-bold tabular-nums text-[var(--signal-dp)] shrink-0">
                                {(item.variance_qty || 0) > 0
                                  ? `+${formatOpnameQty(item.variance_qty)}`
                                  : formatOpnameQty(item.variance_qty)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {session.return_items.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-[var(--signal-unpaid)]">
                          Retur / Rusak ({session.return_items.length})
                        </p>
                        <div className="space-y-1.5">
                          {session.return_items.map((item) => (
                            <div
                              key={`ret-${session.id}-${item.sku_id}`}
                              className="rounded-lg border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] px-2.5 py-1.5 text-xs flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-semibold text-[var(--ledger-ink)] truncate">{item.name}</p>
                                <p className="text-[11px] text-[var(--ledger-muted)]">
                                  {item.return_reason || "Tanpa keterangan"}
                                </p>
                              </div>
                              <span className="font-mono font-bold tabular-nums text-[var(--signal-unpaid)] shrink-0">
                                {formatOpnameQty(item.return_qty)} {item.unit}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
