import React from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  BarChart3,
  ChevronDown,
  MoreHorizontal,
  Scale,
  Settings,
  ShieldAlert,
  Sparkles,
  Upload,
  Users,
} from "lucide-react";

export type GovernanceSubTab = "accounting" | "laporan-umum" | "users" | "config";

export interface GovernanceHubViewProps {
  activeSubTab: GovernanceSubTab;
  onSubTabChange: (tab: GovernanceSubTab) => void;
  onOpenDataHygiene?: () => void;
  onOpenAuditDuplicates?: () => void;
  onOpenImport?: () => void;
  canManageConfig?: boolean;
  userRole?: string | null;
  children: React.ReactNode;
}

export const GovernanceHubView: React.FC<GovernanceHubViewProps> = ({
  activeSubTab,
  onSubTabChange,
  onOpenDataHygiene,
  onOpenAuditDuplicates,
  onOpenImport,
  canManageConfig = false,
  userRole,
  children,
}) => {
  const isOwner = !userRole || userRole === "admin";
  const isAccountant = userRole === "accountant";
  const canViewReports = isOwner || isAccountant;
  const hasOwnerUtilities =
    isOwner && Boolean(onOpenDataHygiene || onOpenAuditDuplicates || onOpenImport);

  return (
    <div className="space-y-2.5 sm:space-y-3.5">
      {/* Editorial Hairline Sub-Navigation & Owner Utilities (Single Row on Mobile) */}
      <div className="flex items-center lg:items-end justify-between gap-1.5 border-b border-[color:var(--ledger-hairline)]">
        <nav
          aria-label="Sub-navigasi laporan dan pengaturan"
          className="flex items-center gap-0.5 sm:gap-1 min-w-0 flex-1 overflow-x-auto no-scrollbar -mb-px"
        >
          {canViewReports && (
            <button
              type="button"
              onClick={() => onSubTabChange("accounting")}
              aria-current={activeSubTab === "accounting" ? "page" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 min-h-[42px] sm:min-h-[38px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-t-md",
                activeSubTab === "accounting"
                  ? "border-[var(--brand-accent-ink)] text-[var(--ledger-ink)]"
                  : "border-transparent text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              )}
            >
              <Scale className="w-3.5 h-3.5 text-[var(--brand-accent-ink)] shrink-0" />
              <span className="sm:hidden">Akuntansi</span>
              <span className="hidden sm:inline">Laporan Akuntansi</span>
            </button>
          )}

          {canViewReports && (
            <button
              type="button"
              onClick={() => onSubTabChange("laporan-umum")}
              aria-current={activeSubTab === "laporan-umum" ? "page" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 min-h-[42px] sm:min-h-[38px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-t-md",
                activeSubTab === "laporan-umum"
                  ? "border-[var(--signal-transfer)] text-[var(--ledger-ink)]"
                  : "border-transparent text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              )}
            >
              <BarChart3 className="w-3.5 h-3.5 text-[var(--signal-transfer)] shrink-0" />
              <span className="sm:hidden">Rekap Umum</span>
              <span className="hidden sm:inline">Laporan Umum</span>
            </button>
          )}

          {canManageConfig && (
            <button
              type="button"
              onClick={() => onSubTabChange("users")}
              aria-current={activeSubTab === "users" ? "page" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 min-h-[42px] sm:min-h-[38px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-t-md",
                activeSubTab === "users"
                  ? "border-[var(--brand-accent-ink)] text-[var(--ledger-ink)]"
                  : "border-transparent text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              )}
            >
              <Users className="w-3.5 h-3.5 text-[var(--brand-accent-ink)] shrink-0" />
              <span>User &amp; Akses</span>
            </button>
          )}

          {canManageConfig && (
            <button
              type="button"
              onClick={() => onSubTabChange("config")}
              aria-current={activeSubTab === "config" ? "page" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 min-h-[42px] sm:min-h-[38px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-t-md",
                activeSubTab === "config"
                  ? "border-[var(--ledger-ink)] text-[var(--ledger-ink)]"
                  : "border-transparent text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              )}
            >
              <Settings className="w-3.5 h-3.5 text-[var(--ledger-muted)] shrink-0" />
              <span className="sm:hidden">Sistem</span>
              <span className="hidden sm:inline">Pengaturan Sistem</span>
            </button>
          )}
        </nav>

        {/* Mobile/Tablet (< lg): Grouped Utility Dropdown */}
        {hasOwnerUtilities && (
          <div className="lg:hidden shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Alat data dan import"
                  className="ledger-press inline-flex items-center gap-1 px-2.5 min-h-[36px] my-0.5 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)]"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                  <span>Alat</span>
                  <ChevronDown className="w-3 h-3 opacity-70" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-52 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-1.5 shadow-xl"
              >
                <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                  Utilitas Data
                </DropdownMenuLabel>
                {onOpenDataHygiene && (
                  <DropdownMenuItem
                    onClick={onOpenDataHygiene}
                    className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                    <span>Rapikan Data</span>
                  </DropdownMenuItem>
                )}
                {onOpenAuditDuplicates && (
                  <DropdownMenuItem
                    onClick={onOpenAuditDuplicates}
                    className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5 text-[var(--signal-dp)]" />
                    <span>Audit Duplikat</span>
                  </DropdownMenuItem>
                )}
                {onOpenImport && (
                  <DropdownMenuItem
                    onClick={onOpenImport}
                    className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 text-[var(--ledger-muted)]" />
                    <span>Import CSV</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {/* Desktop (lg+): Inline Quick Utility Buttons */}
        {hasOwnerUtilities && (
          <div className="hidden lg:flex items-center gap-1.5 pb-1.5 shrink-0">
            {onOpenDataHygiene && (
              <Button
                variant="outline"
                size="sm"
                onClick={onOpenDataHygiene}
                className="h-8 rounded-lg text-xs gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                <span>Rapikan Data</span>
              </Button>
            )}
            {onOpenAuditDuplicates && (
              <Button
                variant="outline"
                size="sm"
                onClick={onOpenAuditDuplicates}
                className="h-8 rounded-lg text-xs gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-[var(--signal-dp)]" />
                <span>Audit Duplikat</span>
              </Button>
            )}
            {onOpenImport && (
              <Button
                variant="outline"
                size="sm"
                onClick={onOpenImport}
                className="h-8 rounded-lg text-xs gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
              >
                <Upload className="w-3.5 h-3.5 text-[var(--ledger-muted)]" />
                <span>Import CSV</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Main Content Area */}
      <div className="min-h-[380px] sm:min-h-[450px]">{children}</div>
    </div>
  );
};
