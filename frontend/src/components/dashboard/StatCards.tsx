import React from "react";
import { formatRupiah, formatRupiahCompact } from "@/lib/formatters";
import { Badge } from "@/components/ui/badge";
import { AccountingBreakdownItem, AccountingInflation } from "@/types";
import {
  TrendingUp,
  TrendingDown,
  Target,
  Tag,
  ArrowLeftRight,
  Truck,
  BookOpen,
  Package,
  Building2,
  Landmark,
  ArrowRight,
  CheckCircle2,
} from "lucide-react";

interface StatCardsProps {
  totalLunas: number;
  totalPengeluaran: number;
  expenseCount: number;
  unpaidCount: number;
  unpaidTotal: number;
  categoryCount: number;
  monthName: string;
  year: number;
  prevMonthName?: string | null;
  prevTotalLunas?: number;
  prevTotalPengeluaran?: number;
  momLunasChangePct?: number | null;
  momTotalChangePct?: number | null;
  monthlyBudgetLimit?: number;
  budgetUsedPct?: number | null;
  categoryBudgets?: Record<string, number>;
  categoryBudgetPercentages?: Record<string, number>;
  isCustomBudget?: boolean;
  perKategori?: Record<string, number>;
  perAccountGroup?: Record<string, number>;
  prevPerAccountGroup?: Record<string, number>;
  momAccountGroupChangePct?: Record<string, number | null>;
  accountingInflation?: AccountingInflation;
  accountingBreakdown?: AccountingBreakdownItem[];
  reimbursePendingCount?: number;
  reimbursePendingTotal?: number;
  totalTukarCash?: number;
  tukarCashCount?: number;
  totalOngkir?: number;
  ongkirCount?: number;
  ongkirReimburseCount?: number;
  ongkirReimburseTotal?: number;
  onFilterUnpaid?: () => void;
  onFilterReimburse?: () => void;
  onOpenBudgetSettings?: () => void;
  onOpenTukarCashOngkir?: (subType?: "all" | "tukar_cash" | "ongkir") => void;
}

export const StatCards: React.FC<StatCardsProps> = ({
  totalLunas,
  totalPengeluaran,
  expenseCount,
  unpaidCount,
  unpaidTotal,
  categoryCount,
  monthName,
  year,
  prevMonthName,
  prevTotalLunas = 0,
  prevTotalPengeluaran = 0,
  momLunasChangePct,
  momTotalChangePct,
  monthlyBudgetLimit = 0,
  budgetUsedPct,
  categoryBudgets = {},
  categoryBudgetPercentages = {},
  isCustomBudget = false,
  perKategori = {},
  perAccountGroup = {},
  prevPerAccountGroup = {},
  momAccountGroupChangePct = {},
  accountingInflation,
  reimbursePendingCount = 0,
  reimbursePendingTotal = 0,
  totalTukarCash = 0,
  tukarCashCount = 0,
  totalOngkir = 0,
  ongkirCount = 0,
  ongkirReimburseCount = 0,
  ongkirReimburseTotal = 0,
  onFilterUnpaid,
  onFilterReimburse,
  onOpenBudgetSettings,
  onOpenTukarCashOngkir,
}) => {
  const renderMomBadge = (pct?: number | null, prevVal?: number) => {
    if (pct === undefined || pct === null) return null;
    const isUp = pct > 0;
    const isZero = pct === 0;
    const IconTrend = isUp ? TrendingUp : TrendingDown;
    const badgeColor = isZero
      ? "bg-[var(--ledger-recessed)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)]"
      : isUp
      ? "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)]"
      : "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border-[var(--signal-cleared-border)]";

    return (
      <span
        title={prevVal ? `Bulan ${prevMonthName || "lalu"}: ${formatRupiah(prevVal)}` : undefined}
        className={`inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border tabular-nums ${badgeColor}`}
      >
        {!isZero && <IconTrend className="w-2.5 h-2.5 shrink-0" />}
        {isUp ? `+${pct}%` : `${pct}%`} vs {prevMonthName ? prevMonthName.slice(0, 3) : "bln lalu"}
      </span>
    );
  };

  const renderAccountingInflationBadge = (
    pct?: number | null,
    prevVal?: number,
    label?: string
  ) => {
    if (pct === undefined || pct === null) {
      if (prevVal === 0 || prevVal === undefined) {
        return (
          <span className="inline-flex items-center gap-1 text-[9px] font-medium px-1.5 py-0.5 rounded-md bg-white/10 text-[#C6D1CC] border border-white/15 tabular-nums">
            Bln lalu: Rp 0
          </span>
        );
      }
      return null;
    }

    const isUp = pct > 0;
    const isZero = pct === 0;
    const IconTrend = isUp ? TrendingUp : TrendingDown;

    const badgeClasses = isZero
      ? "bg-white/10 text-[#D7E0DC] border-white/20"
      : isUp
      ? "bg-[#F27B82]/20 text-[#FCA5AA] border-[#F27B82]/40"
      : "bg-[#5FD0A8]/20 text-[#86E6C3] border-[#5FD0A8]/40";

    const prefix = label ? `${label} ` : "";
    const changeText = isUp ? `+${pct}%` : `${pct}%`;
    const titleText =
      prevVal !== undefined
        ? `Bulan ${prevMonthName || "lalu"}: ${formatRupiah(prevVal)} (${changeText})`
        : undefined;

    return (
      <span
        title={titleText}
        className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-md border tracking-tight tabular-nums ${badgeClasses}`}
      >
        {!isZero && <IconTrend className="w-2.5 h-2.5 shrink-0" />}
        <span>
          {prefix}
          {changeText}
        </span>
        <span className="text-[9px] opacity-80 font-normal">
          vs {prevMonthName ? prevMonthName.slice(0, 3) : "bln lalu"}
        </span>
      </span>
    );
  };

  const catBudgetEntries = Object.entries(categoryBudgets).filter(([, limit]) => limit > 0);
  const sumCatBudgets = catBudgetEntries.reduce((acc, [, limit]) => acc + limit, 0);
  const effectiveTotalBudget = monthlyBudgetLimit > 0 ? monthlyBudgetLimit : sumCatBudgets;

  const hasBudget = effectiveTotalBudget > 0 || catBudgetEntries.length > 0;
  const pct =
    budgetUsedPct ??
    (effectiveTotalBudget > 0
      ? Math.round((totalPengeluaran / effectiveTotalBudget) * 1000) / 10
      : 0);
  const clampedPct = Math.min(100, Math.max(0, pct));
  const isOverBudget = pct >= 95;
  const isWarningBudget = pct >= 75 && pct < 95;

  const barColor = isOverBudget
    ? "bg-[var(--signal-unpaid)]"
    : isWarningBudget
    ? "bg-[var(--signal-dp)]"
    : "bg-[var(--brand-accent)]";

  const curHpp = perAccountGroup["HPP"] || 0;
  const curOpex = perAccountGroup["OPEX"] || 0;
  const curAsset = perAccountGroup["ASSET"] || 0;
  const curRealExpense = curHpp + curOpex;

  const prevHpp = prevPerAccountGroup["HPP"] || 0;
  const prevOpex = prevPerAccountGroup["OPEX"] || 0;
  const prevAsset = prevPerAccountGroup["ASSET"] || 0;
  const prevRealExpense =
    accountingInflation?.prev_laba_rugi_total ?? prevHpp + prevOpex;

  const momHppPct =
    accountingInflation?.hpp_inflation_pct ??
    momAccountGroupChangePct["HPP"] ??
    (prevHpp > 0 ? Math.round(((curHpp - prevHpp) / prevHpp) * 1000) / 10 : null);

  const momOpexPct =
    accountingInflation?.opex_inflation_pct ??
    momAccountGroupChangePct["OPEX"] ??
    (prevOpex > 0 ? Math.round(((curOpex - prevOpex) / prevOpex) * 1000) / 10 : null);

  const momAssetPct =
    accountingInflation?.asset_change_pct ??
    momAccountGroupChangePct["ASSET"] ??
    (prevAsset > 0 ? Math.round(((curAsset - prevAsset) / prevAsset) * 1000) / 10 : null);

  const momRealPct =
    accountingInflation?.laba_rugi_inflation_pct ??
    momAccountGroupChangePct["LABA_RUGI"] ??
    (prevRealExpense > 0
      ? Math.round(((curRealExpense - prevRealExpense) / prevRealExpense) * 1000) / 10
      : null);

  const paidRatio =
    totalPengeluaran > 0
      ? Math.min(100, Math.round((totalLunas / totalPengeluaran) * 100))
      : 100;

  return (
    <div className="space-y-3.5">
      {/* Banner Notifikasi Reimbursement / Talangan Pending */}
      {reimbursePendingCount > 0 && (
        <button
          type="button"
          onClick={onFilterReimburse}
          className="w-full text-left space-y-2.5 px-4 py-3 bg-[var(--signal-talangan-soft)] border border-[var(--signal-talangan-border)] border-l-[3px] border-l-[var(--signal-talangan)] rounded-xl hover:opacity-95 transition-opacity ledger-press"
        >
          <div className="flex items-start gap-2.5">
            <Tag className="w-4 h-4 text-[var(--signal-talangan)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-bold text-[var(--ledger-ink)] flex items-center gap-2 flex-wrap">
                <span>{reimbursePendingCount} Talangan Pending</span>
                <span className="bg-[var(--ledger-surface)] text-[var(--signal-talangan)] border border-[var(--signal-talangan-border)] text-[10px] px-2 py-0.5 rounded-md font-semibold">
                  Perlu Reimburse
                </span>
              </p>
              <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5 tabular-nums">
                Total:{" "}
                <strong className="text-[var(--ledger-ink)]" title={formatRupiah(reimbursePendingTotal)}>
                  <span className="sm:hidden">{formatRupiahCompact(reimbursePendingTotal)}</span>
                  <span className="hidden sm:inline">{formatRupiah(reimbursePendingTotal)}</span>
                </strong>
              </p>
            </div>
          </div>
          <div>
            <span className="w-full sm:w-auto justify-center text-xs font-semibold text-[var(--signal-talangan)] bg-[var(--ledger-surface)] px-3 py-2 rounded-lg border border-[var(--signal-talangan-border)] inline-flex items-center gap-1.5">
              <span>Tinjau Talangan</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </span>
          </div>
        </button>
      )}

      {/* 1. Asymmetric Editorial Ledger Hero Strip (One Focal Point + Supporting Hairline Cells) */}
      <section
        aria-label="Ringkasan kas dan pengeluaran utama"
        className="rounded-2xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[color:var(--ledger-hairline)]">
          {/* Focal Cell (5 cols): Kas Terbayar / Lunas */}
          <div className="lg:col-span-5 p-4 sm:p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ledger-muted)]">
                Kas Terbayar (Lunas) · {monthName} {year}
              </span>
              {renderMomBadge(momLunasChangePct, prevTotalLunas)}
            </div>

            <div className="space-y-1.5">
              <div
                className="text-2xl sm:text-3xl font-extrabold tracking-tight tabular-nums text-[var(--brand-accent-ink)]"
                title={formatRupiah(totalLunas)}
              >
                <span className="sm:hidden">{formatRupiahCompact(totalLunas)}</span>
                <span className="hidden sm:inline">{formatRupiah(totalLunas)}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--ledger-muted)]">
                <span title={formatRupiah(totalPengeluaran)}>
                  Dari total belanja{" "}
                  <strong className="text-[var(--ledger-ink)] tabular-nums">
                    <span className="sm:hidden">{formatRupiahCompact(totalPengeluaran)}</span>
                    <span className="hidden sm:inline">{formatRupiah(totalPengeluaran)}</span>
                  </strong>
                </span>
                <span className="font-mono text-[11px] font-semibold text-[var(--brand-accent-ink)] tabular-nums">
                  {paidRatio}% lunas
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--ledger-recessed)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--brand-accent)] transition-all duration-300"
                  style={{ width: `${paidRatio}%` }}
                />
              </div>
            </div>
          </div>

          {/* Supporting Cell (3 cols): Volume Transaksi & Kategori */}
          <div className="lg:col-span-3 p-4 sm:p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ledger-muted)]">
                Volume Catatan
              </span>
              {renderMomBadge(momTotalChangePct, prevTotalPengeluaran)}
            </div>

            <div className="space-y-1">
              <div className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums text-[var(--ledger-ink)]">
                {expenseCount} <span className="text-sm font-medium text-[var(--ledger-muted)]">item</span>
              </div>
              <p className="text-xs text-[var(--ledger-muted)]">
                Tersebar di{" "}
                <strong className="text-[var(--ledger-ink)] tabular-nums">{categoryCount} kategori</strong> aktif
              </p>
            </div>
          </div>

          {/* Supporting Actionable Cell (4 cols): Tagihan Belum Lunas */}
          <button
            type="button"
            onClick={onFilterUnpaid}
            className={`lg:col-span-4 p-4 sm:p-5 text-left flex flex-col justify-between gap-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
              unpaidCount > 0
                ? "signal-surface-unpaid-subtle hover:bg-[var(--signal-unpaid-soft)]"
                : "hover:bg-[var(--ledger-recessed)]"
            }`}
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <span className="text-xs font-semibold text-[var(--ledger-muted)]">
                Tagihan Belum Lunas
              </span>
              {unpaidCount > 0 ? (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border border-[var(--signal-unpaid-border)]">
                  {unpaidCount} pending
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--signal-cleared)]">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Bersih</span>
                </span>
              )}
            </div>

            <div className="flex items-end justify-between gap-2 w-full">
              <div>
                <div
                  className={`text-xl sm:text-2xl font-bold tracking-tight tabular-nums ${
                    unpaidCount > 0 ? "text-[var(--signal-unpaid)]" : "text-[var(--ledger-ink)]"
                  }`}
                  title={formatRupiah(unpaidTotal)}
                >
                  <span className="sm:hidden">{formatRupiahCompact(unpaidTotal)}</span>
                  <span className="hidden sm:inline">{formatRupiah(unpaidTotal)}</span>
                </div>
                <p className="text-xs text-[var(--ledger-muted)] mt-0.5">
                  {unpaidCount > 0 ? "Perlu pelunasan ke supplier" : "Tidak ada tagihan tempo"}
                </p>
              </div>
              {unpaidCount > 0 && (
                <span className="text-xs font-semibold text-[var(--signal-unpaid)] inline-flex items-center gap-1 shrink-0">
                  <span>Tinjau</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </span>
              )}
            </div>
          </button>
        </div>
      </section>

      {/* 2. Klasifikasi Akuntansi Standar (SAK EMKM): High-Contrast Anchor Ledger Band */}
      <div className="bg-[var(--ledger-anchor)] text-[var(--ledger-anchor-ink)] border border-[color:var(--ledger-hairline)] rounded-2xl overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-white/10 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <BookOpen className="w-4 h-4 text-[#F2B45A] shrink-0" />
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs md:text-sm font-bold text-[#F5F2EB]">
                  Klasifikasi Akuntansi (SAK EMKM)
                </span>
                <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-white/10 text-[#F2B45A] border border-white/15">
                  COA
                </span>
              </div>
              <p className="text-[11px] text-[#B6C2BC] mt-0.5">
                Pemisahan Harga Pokok (HPP), Beban Operasional (OPEX), dan Belanja Modal (Aset)
              </p>
            </div>
          </div>

          <div className="text-left sm:text-right space-y-0.5">
            <div className="flex items-center sm:justify-end gap-1.5 flex-wrap">
              <span className="text-[10px] text-[#B6C2BC] font-medium">Beban Laba Rugi Riil</span>
              {renderAccountingInflationBadge(momRealPct, prevRealExpense, "Inflasi")}
            </div>
            <div className="flex items-baseline sm:justify-end gap-2 flex-wrap">
              <span className="text-base md:text-lg font-extrabold text-[#F2B45A] tabular-nums">
                {formatRupiah(curRealExpense)}
              </span>
              {prevRealExpense > 0 && (
                <span className="text-[10px] text-[#B6C2BC] tabular-nums">
                  (Bln lalu: {formatRupiah(prevRealExpense)})
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-white/10">
          {/* HPP Column */}
          <div className="p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <div className="flex items-center gap-1.5 text-[#F2B45A] text-xs font-semibold">
                <Package className="w-3.5 h-3.5" />
                <span>HPP / Biaya Pokok</span>
              </div>
              {renderAccountingInflationBadge(momHppPct, prevHpp)}
            </div>
            <div className="text-lg md:text-xl font-bold tracking-tight text-white tabular-nums">
              {formatRupiah(curHpp)}
            </div>
            <div className="text-[11px] text-[#B6C2BC] tabular-nums">
              Bulan lalu: {formatRupiah(prevHpp)}
            </div>
            <p className="text-[10.5px] text-[#B6C2BC] leading-snug">
              Bahan baku, kemasan, &amp; ongkir.
            </p>
          </div>

          {/* OPEX Column */}
          <div className="p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <div className="flex items-center gap-1.5 text-[#78AEE6] text-xs font-semibold">
                <Building2 className="w-3.5 h-3.5" />
                <span>Beban Operasional (OPEX)</span>
              </div>
              {renderAccountingInflationBadge(momOpexPct, prevOpex)}
            </div>
            <div className="text-lg md:text-xl font-bold tracking-tight text-white tabular-nums">
              {formatRupiah(curOpex)}
            </div>
            <div className="text-[11px] text-[#B6C2BC] tabular-nums">
              Bulan lalu: {formatRupiah(prevOpex)}
            </div>
            <p className="text-[10.5px] text-[#B6C2BC] leading-snug">
              Listrik, gas, operasional &amp; perawatan.
            </p>
          </div>

          {/* Capex Column */}
          <div className="p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <div className="flex items-center gap-1.5 text-[#B69DF8] text-xs font-semibold">
                <Landmark className="w-3.5 h-3.5" />
                <span>Aset Tetap (Capex)</span>
              </div>
              {renderAccountingInflationBadge(momAssetPct, prevAsset)}
            </div>
            <div className="text-lg md:text-xl font-bold tracking-tight text-white tabular-nums">
              {formatRupiah(curAsset)}
            </div>
            <div className="text-[11px] text-[#B6C2BC] tabular-nums">
              Bulan lalu: {formatRupiah(prevAsset)}
            </div>
            <p className="text-[10.5px] text-[#B6C2BC] leading-snug">
              {curAsset > 0
                ? "Peralatan kerja (masuk neraca)."
                : "Belum ada belanja aset."}
            </p>
          </div>
        </div>

        {accountingInflation?.items_compared_count && accountingInflation.items_compared_count > 0 ? (
          <div className="px-4 py-2.5 sm:px-5 bg-white/5 border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-[#D7E0DC]">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-3.5 h-3.5 text-[#F2B45A] shrink-0" />
              <span>
                <strong>Indikator Inflasi Bahan Baku:</strong> Rata-rata perubahan harga satuan HPP{" "}
                <span
                  className={
                    accountingInflation.price_inflation_pct && accountingInflation.price_inflation_pct > 0
                      ? "text-[#FCA5AA] font-bold tabular-nums"
                      : "text-[#86E6C3] font-bold tabular-nums"
                  }
                >
                  {accountingInflation.price_inflation_pct && accountingInflation.price_inflation_pct > 0
                    ? `+${accountingInflation.price_inflation_pct}%`
                    : `${accountingInflation.price_inflation_pct || 0}%`}
                </span>{" "}
                dibanding bulan {prevMonthName || "lalu"}.
              </span>
            </div>
            <div className="flex items-center gap-2 text-[10px] font-mono shrink-0 tabular-nums">
              <span className="text-[#FCA5AA] font-semibold">
                {accountingInflation.items_inflated_count || 0} naik
              </span>
              <span className="text-white/30">·</span>
              <span className="text-[#86E6C3] font-semibold">
                {accountingInflation.items_deflated_count || 0} turun
              </span>
              <span className="text-white/30">·</span>
              <span className="text-[#B6C2BC]">
                {accountingInflation.items_stable_count || 0} stabil
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {/* 3. Mutasi Kasir & Logistik Strip (Tukar Cash & Biaya Ongkir dalam 1 Strip Hairline) */}
      <div className="rounded-2xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[color:var(--ledger-hairline)]">
        <button
          type="button"
          onClick={() => onOpenTukarCashOngkir?.("tukar_cash")}
          className="p-4 text-left ledger-hover-recessed transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-2">
              <ArrowLeftRight className="w-4 h-4 text-[var(--signal-transfer)] shrink-0" />
              <span className="text-xs font-bold text-[var(--ledger-ink)]">
                Tukar Cash (Tarik Tunai)
              </span>
            </div>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border border-[var(--signal-transfer-border)]">
              Kasir ⇄ Rekening
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-lg md:text-xl font-bold tracking-tight tabular-nums text-[var(--ledger-ink)]">
              {formatRupiah(totalTukarCash)}
            </span>
            <span className="text-xs text-[var(--brand-accent-ink)] font-semibold inline-flex items-center gap-1 group-hover:translate-x-0.5 transition-transform">
              <span>Rincian</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </span>
          </div>
          <p className="text-[11px] text-[var(--ledger-muted)] mt-1">
            {tukarCashCount > 0
              ? `${tukarCashCount} transaksi tarik tunai kasir (netral, tidak membebani OPEX)`
              : "Belum ada mutasi tarik tunai bulan ini"}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onOpenTukarCashOngkir?.("ongkir")}
          className="p-4 text-left ledger-hover-recessed transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-[var(--brand-accent-ink)] shrink-0" />
              <span className="text-xs font-bold text-[var(--ledger-ink)]">
                Biaya Ongkir &amp; Kurir
              </span>
            </div>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border border-[var(--brand-soft-border)]">
              Logistik
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-lg md:text-xl font-bold tracking-tight tabular-nums text-[var(--ledger-ink)]">
              {formatRupiah(totalOngkir)}
            </span>
            <span className="text-xs text-[var(--brand-accent-ink)] font-semibold inline-flex items-center gap-1 group-hover:translate-x-0.5 transition-transform">
              <span>Rincian</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </span>
          </div>
          <p className="text-[11px] text-[var(--ledger-muted)] mt-1">
            {ongkirCount > 0
              ? `${ongkirCount} pengiriman${
                  ongkirReimburseCount > 0
                    ? ` · ${ongkirReimburseCount} talangan e-wallet: ${formatRupiah(ongkirReimburseTotal)}`
                    : ""
                }`
              : "Belum ada catatan ongkir bulan ini"}
          </p>
        </button>
      </div>

      {/* 4. Monthly Budget Alert Progress Bar (Overall + Per Category) */}
      {hasBudget ? (
        <div className="bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] rounded-2xl p-4 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Target
                className={`w-4 h-4 shrink-0 ${
                  isOverBudget
                    ? "text-[var(--signal-unpaid)]"
                    : isWarningBudget
                    ? "text-[var(--signal-dp)]"
                    : "text-[var(--brand-accent-ink)]"
                }`}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-[var(--ledger-ink)]">
                    Anggaran Keseluruhan ({monthName} {year})
                  </span>
                  {isCustomBudget && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] font-semibold border border-[var(--brand-soft-border)]">
                      Kustom Bulan Ini
                    </span>
                  )}
                  <Badge
                    variant="outline"
                    className={`text-[10px] px-1.5 py-0 font-semibold tabular-nums ${
                      isOverBudget
                        ? "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[var(--signal-unpaid-border)]"
                        : isWarningBudget
                        ? "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)]"
                        : "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border-[var(--signal-cleared-border)]"
                    }`}
                  >
                    {pct}% Terpakai
                  </Badge>
                </div>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5 tabular-nums">
                  Terpakai <strong className="text-[var(--ledger-ink)]">{formatRupiah(totalPengeluaran)}</strong> dari plafon{" "}
                  <strong className="text-[var(--ledger-ink)]">{formatRupiah(effectiveTotalBudget)}</strong>
                  {effectiveTotalBudget >= totalPengeluaran
                    ? ` · Sisa ${formatRupiah(effectiveTotalBudget - totalPengeluaran)}`
                    : ` · Melebihi batas ${formatRupiah(totalPengeluaran - effectiveTotalBudget)}!`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 w-full sm:w-64 shrink-0">
              <div className="flex-1 h-2 bg-[var(--ledger-recessed)] rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                  style={{ width: `${clampedPct}%` }}
                />
              </div>
              {onOpenBudgetSettings && (
                <button
                  type="button"
                  onClick={onOpenBudgetSettings}
                  className="text-[11px] font-semibold text-[var(--brand-accent-ink)] hover:underline shrink-0 inline-flex items-center gap-1"
                >
                  <Target className="w-3 h-3" />
                  <span>Atur Anggaran</span>
                </button>
              )}
            </div>
          </div>

          {catBudgetEntries.length > 0 && (
            <div className="pt-3 border-t border-[color:var(--ledger-hairline)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {catBudgetEntries.map(([catName, catLimit]) => {
                const used = perKategori[catName] || 0;
                const catPct = Math.round((used / catLimit) * 1000) / 10;
                const clampedCat = Math.min(100, Math.max(0, catPct));
                const isCatOver = catPct >= 95;
                const isCatWarn = catPct >= 75 && catPct < 95;
                const allocatedPct = categoryBudgetPercentages[catName];
                const catBarColor = isCatOver
                  ? "bg-[var(--signal-unpaid)]"
                  : isCatWarn
                  ? "bg-[var(--signal-dp)]"
                  : "bg-[var(--brand-accent)]";

                return (
                  <div
                    key={catName}
                    className="p-2.5 rounded-xl bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-xs gap-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-[var(--ledger-ink)] truncate">
                          {catName}
                        </span>
                        {allocatedPct !== undefined && allocatedPct > 0 && (
                          <span className="text-[9px] px-1 py-0.2 rounded bg-[var(--ledger-surface)] text-[var(--ledger-muted)] border border-[color:var(--ledger-hairline)] font-medium shrink-0 tabular-nums">
                            {allocatedPct}%
                          </span>
                        )}
                      </div>
                      <span
                        className={`text-[10px] font-bold tabular-nums shrink-0 ${
                          isCatOver
                            ? "text-[var(--signal-unpaid)]"
                            : isCatWarn
                            ? "text-[var(--signal-dp)]"
                            : "text-[var(--signal-cleared)]"
                        }`}
                      >
                        {catPct}%
                      </span>
                    </div>
                    <div className="h-1.5 bg-[var(--ledger-surface)] rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${catBarColor}`}
                        style={{ width: `${clampedCat}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-[var(--ledger-muted)] tabular-nums">
                      <span>{formatRupiah(used)}</span>
                      <span>/ {formatRupiah(catLimit)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        onOpenBudgetSettings && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onOpenBudgetSettings}
              className="text-xs text-[var(--ledger-muted)] hover:text-[var(--brand-accent-ink)] inline-flex items-center gap-1.5 font-medium transition-colors"
            >
              <Target className="w-3.5 h-3.5" />
              <span>Atur Target Anggaran (Keseluruhan &amp; Per Kategori)</span>
            </button>
          </div>
        )
      )}
    </div>
  );
};
