import React, { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  CalendarClock,
  Check,
  ChevronDown,
  Download,
  HandCoins,
  Landmark,
  LayoutDashboard,
  MoreHorizontal,
  ReceiptText,
  Repeat2,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { type AppTab, isTabAllowedForRole } from "@/lib/roleAccess";
import { CashflowExportDialog } from "./CashflowExportDialog";

export type CashflowSubTab =
  | "overview"
  | "transactions"
  | "unpaid"
  | "talangan"
  | "cash-delivery"
  | "bank-transfers"
  | "incoming"
  | "advanced";

export interface CashflowHubViewProps {
  activeSubTab: CashflowSubTab;
  onSubTabChange: (tab: CashflowSubTab) => void;
  onOpenAddExpense: () => void;
  unpaidCount?: number;
  unpaidTotal?: number;
  reimburseCount?: number;
  reimburseTotal?: number;
  totalPengeluaran?: number;
  userRole?: string | null;
  currentMonth?: number;
  currentMonthEnd?: number;
  currentYear?: number;
  children: React.ReactNode;
}

interface CashflowTabDef {
  id: CashflowSubTab;
  appTab: AppTab;
  label: string;
  mobileLabel: string;
  icon: LucideIcon;
  iconColorClass: string;
  activeBorderClass: string;
  badgeCount?: number;
  badgeClass?: string;
  mobilePrimary?: boolean;
}

export const CashflowHubView: React.FC<CashflowHubViewProps> = ({
  activeSubTab,
  onSubTabChange,
  unpaidCount = 0,
  reimburseCount = 0,
  userRole,
  currentMonth,
  currentMonthEnd,
  currentYear,
  children,
}) => {
  const role = userRole || "admin";
  const isStaff = role === "staff";
  const [isExportDialogOpen, setIsExportDialogOpen] = useState<boolean>(false);

  const allowedTabs = useMemo<CashflowTabDef[]>(() => {
    const allDefs: CashflowTabDef[] = [
      {
        id: "overview",
        appTab: "overview",
        label: "Ringkasan",
        mobileLabel: "Ringkas",
        icon: LayoutDashboard,
        iconColorClass: "text-[var(--brand-accent-ink)]",
        activeBorderClass: "border-[var(--brand-accent-ink)] text-[var(--ledger-ink)]",
        mobilePrimary: true,
      },
      {
        id: "transactions",
        appTab: "transactions",
        label: "Transaksi",
        mobileLabel: "Belanja",
        icon: ReceiptText,
        iconColorClass: "text-[var(--brand-accent-ink)]",
        activeBorderClass: "border-[var(--brand-accent-ink)] text-[var(--ledger-ink)]",
        mobilePrimary: true,
      },
      {
        id: "incoming",
        appTab: "incoming",
        label: "Uang Masuk",
        mobileLabel: "Kas Masuk",
        icon: ArrowDownToLine,
        iconColorClass: "text-[var(--signal-cleared)]",
        activeBorderClass: "border-[var(--signal-cleared)] text-[var(--signal-cleared)]",
        mobilePrimary: role === "admin_input",
      },
      {
        id: "unpaid",
        appTab: "unpaid",
        label: "Belum Lunas",
        mobileLabel: "Tempo",
        icon: CalendarClock,
        iconColorClass: "text-[var(--signal-unpaid)]",
        activeBorderClass: "border-[var(--signal-unpaid)] text-[var(--signal-unpaid)]",
        badgeCount: unpaidCount,
        badgeClass: "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]",
        mobilePrimary: true,
      },
      {
        id: "talangan",
        appTab: "talangan",
        label: "Talangan",
        mobileLabel: "Talangan",
        icon: HandCoins,
        iconColorClass: "text-[var(--signal-talangan)]",
        activeBorderClass: "border-[var(--signal-talangan)] text-[var(--signal-talangan)]",
        badgeCount: reimburseCount,
        badgeClass: "bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)]",
        mobilePrimary: role === "admin_input",
      },
      {
        id: "bank-transfers",
        appTab: "bank-transfers",
        label: "Transfer Dana",
        mobileLabel: "Transfer",
        icon: Repeat2,
        iconColorClass: "text-[var(--signal-transfer)]",
        activeBorderClass: "border-[var(--signal-transfer)] text-[var(--signal-transfer)]",
      },
      {
        id: "cash-delivery",
        appTab: "tukar-cash-ongkir",
        label: "Kurir & Kasir",
        mobileLabel: "Kurir",
        icon: ArrowLeftRight,
        iconColorClass: "text-[var(--signal-transfer)]",
        activeBorderClass: "border-[var(--signal-transfer)] text-[var(--ledger-ink)]",
      },
      {
        id: "advanced",
        appTab: "transaksi-lanjutan",
        label: "Modal & Pinjaman",
        mobileLabel: "Modal",
        icon: Landmark,
        iconColorClass: "text-[var(--signal-dp)]",
        activeBorderClass: "border-[var(--signal-dp)] text-[var(--signal-dp)]",
      },
    ];

    return allDefs.filter((def) => isTabAllowedForRole(role, def.appTab));
  }, [role, unpaidCount, reimburseCount]);

  // On mobile (< md), keep up to 3 primary tabs visible inline and group the rest + Export Cashflow into a Sub-Menu dropdown
  const mobilePrimaryTabs = useMemo(
    () => allowedTabs.filter((t) => t.mobilePrimary).slice(0, 3),
    [allowedTabs]
  );
  const mobilePrimaryIds = useMemo(
    () => new Set(mobilePrimaryTabs.map((t) => t.id)),
    [mobilePrimaryTabs]
  );
  const mobileOverflowTabs = useMemo(
    () => allowedTabs.filter((t) => !mobilePrimaryIds.has(t.id)),
    [allowedTabs, mobilePrimaryIds]
  );
  const activeOverflowTab = useMemo(
    () => mobileOverflowTabs.find((t) => t.id === activeSubTab) || null,
    [mobileOverflowTabs, activeSubTab]
  );
  const overflowBadgeTotal = useMemo(
    () =>
      mobileOverflowTabs.reduce((sum, t) => sum + (t.badgeCount || 0), 0),
    [mobileOverflowTabs]
  );

  return (
    <div className="space-y-2.5 sm:space-y-3.5">
      {/* Top Bar: Mobile Compact Sub-Menu Bar (< md) & Full Editorial Hairline Sub-Navigation (md+) */}
      {(allowedTabs.length > 1 || !isStaff) && (
        <div className="border-b border-[color:var(--ledger-hairline)]">
          {/* Mobile (< md): Single-row concise sub-tabs + Sub-Menu dropdown (zero second-row button wrap) */}
          <div className="flex md:hidden items-center justify-between gap-1 -mb-px">
            <nav
              aria-label="Sub-navigasi kas mobile"
              className="flex items-center gap-0.5 min-w-0 flex-1 overflow-x-auto no-scrollbar"
            >
              {mobilePrimaryTabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeSubTab === tab.id;
                const badge = tab.badgeCount || 0;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onSubTabChange(tab.id)}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "inline-flex items-center gap-1 px-2.5 min-h-[42px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-t-md",
                      isActive
                        ? tab.activeBorderClass
                        : "border-transparent text-[var(--ledger-muted)]"
                    )}
                  >
                    <Icon className={cn("w-3.5 h-3.5 shrink-0", tab.iconColorClass)} />
                    <span>{tab.mobileLabel}</span>
                    {badge > 0 && (
                      <span
                        className={cn(
                          "text-[10px] font-mono-ledger tabular-nums px-1.5 py-0.2 rounded-full font-bold",
                          tab.badgeClass
                        )}
                      >
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}

              {/* Show currently active secondary sub-tab inline when selected */}
              {activeOverflowTab && (
                <button
                  type="button"
                  onClick={() => onSubTabChange(activeOverflowTab.id)}
                  aria-current="page"
                  className={cn(
                    "inline-flex items-center gap-1 px-2.5 min-h-[42px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors rounded-t-md",
                    activeOverflowTab.activeBorderClass
                  )}
                >
                  <activeOverflowTab.icon
                    className={cn("w-3.5 h-3.5 shrink-0", activeOverflowTab.iconColorClass)}
                  />
                  <span>{activeOverflowTab.mobileLabel}</span>
                </button>
              )}
            </nav>

            {(mobileOverflowTabs.length > 0 || !isStaff) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Sub-menu kas dan ekspor"
                    className={cn(
                      "ledger-press inline-flex items-center gap-1 px-2.5 min-h-[38px] my-0.5 rounded-lg border text-xs font-semibold shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      activeOverflowTab
                        ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                        : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                    )}
                  >
                    <MoreHorizontal className="w-3.5 h-3.5" />
                    <span>Sub-Menu</span>
                    {!activeOverflowTab && overflowBadgeTotal > 0 && (
                      <span className="text-[10px] font-bold tabular-nums px-1.5 py-0.2 rounded-full bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)]">
                        {overflowBadgeTotal}
                      </span>
                    )}
                    <ChevronDown className="w-3 h-3 opacity-70" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-56 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-1.5 shadow-xl"
                >
                  {mobileOverflowTabs.length > 0 && (
                    <>
                      <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                        Sub-Menu Kas &amp; Rekening
                      </DropdownMenuLabel>
                      {mobileOverflowTabs.map((tab) => {
                        const Icon = tab.icon;
                        const isActive = activeSubTab === tab.id;
                        const badge = tab.badgeCount || 0;
                        return (
                          <DropdownMenuItem
                            key={tab.id}
                            onClick={() => onSubTabChange(tab.id)}
                            className="min-h-[40px] text-xs gap-2 rounded-lg cursor-pointer justify-between"
                          >
                            <span className="inline-flex items-center gap-2 font-medium">
                              <Icon className={cn("w-3.5 h-3.5 shrink-0", tab.iconColorClass)} />
                              <span>{tab.label}</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              {badge > 0 && (
                                <span
                                  className={cn(
                                    "text-[10px] font-bold tabular-nums px-1.5 py-0.5 rounded-full",
                                    tab.badgeClass
                                  )}
                                >
                                  {badge}
                                </span>
                              )}
                              {isActive && (
                                <Check className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                              )}
                            </span>
                          </DropdownMenuItem>
                        );
                      })}
                    </>
                  )}
                  {!isStaff && (
                    <>
                      {mobileOverflowTabs.length > 0 && <DropdownMenuSeparator />}
                      <DropdownMenuItem
                        onClick={() => setIsExportDialogOpen(true)}
                        className="min-h-[40px] text-xs gap-2 rounded-lg cursor-pointer font-medium"
                      >
                        <Download className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                        <span>Export Arus Kas (CSV)</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          {/* Desktop (md+): Full Hairline Sub-Navigation & Export Button */}
          <div className="hidden md:flex items-end justify-between gap-2">
            <nav
              aria-label="Sub-navigasi kas dan pengeluaran"
              className="flex items-center gap-0.5 xl:gap-1 flex-1 min-w-0 overflow-x-auto no-scrollbar -mb-px pr-1"
            >
              {allowedTabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeSubTab === tab.id;
                const badge = tab.badgeCount || 0;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onSubTabChange(tab.id)}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "inline-flex items-center gap-1.5 px-2 xl:px-2.5 min-h-[38px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-t-md",
                      isActive
                        ? tab.activeBorderClass
                        : "border-transparent text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                    )}
                  >
                    <Icon className={cn("w-3.5 h-3.5", tab.iconColorClass)} />
                    <span>{tab.label}</span>
                    {badge > 0 && (
                      <span
                        className={cn(
                          "ml-0.5 text-[10px] font-mono-ledger tabular-nums px-1.5 py-0.5 rounded-full font-bold",
                          tab.badgeClass
                        )}
                      >
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {!isStaff && (
              <div className="flex items-center gap-2 shrink-0 pb-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setIsExportDialogOpen(true)}
                  className="min-h-[34px] px-2.5 rounded-lg text-xs font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:border-[var(--brand-soft-border)] hover:text-[var(--brand-accent-ink)] ledger-press"
                  title="Export Arus Kas Harian (Cash In, Cash Out, Saldo Harian)"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                  <span>Export Cashflow</span>
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      <CashflowExportDialog
        isOpen={isExportDialogOpen}
        onClose={() => setIsExportDialogOpen(false)}
        initialMonth={currentMonth}
        initialMonthEnd={currentMonthEnd}
        initialYear={currentYear}
      />

      {/* Main Content Area */}
      <div className="min-h-[380px] sm:min-h-[450px]">{children}</div>
    </div>
  );
};
