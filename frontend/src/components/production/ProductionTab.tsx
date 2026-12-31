import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getBaseCakeStock } from "@/lib/api";
import { ProductionInputView } from "./ProductionInputView";
import { BaseCakeStockView } from "./BaseCakeStockView";
import { ProductionDashboardView } from "./ProductionDashboardView";
import { CustomCakeMappingsDialog } from "@/components/menu/CustomCakeMappingsDialog";
import { SpreadsheetImportDialog } from "@/components/common/SpreadsheetImportDialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BarChart3, Boxes, CakeSlice, ClipboardCheck, FileSpreadsheet } from "lucide-react";

type ProductionSubTab = "input" | "base-stock" | "dashboard";

interface ProductionTabProps {
  userRole?: string | null;
  defaultMonth: number;
  defaultYear: number;
  defaultActorName: string;
}

export const ProductionTab: React.FC<ProductionTabProps> = ({
  userRole,
  defaultMonth,
  defaultYear,
  defaultActorName,
}) => {
  const canManageCatalog = !userRole || userRole === "admin" || userRole === "admin_input";
  const canWriteProduction =
    !userRole ||
    userRole === "admin" ||
    userRole === "admin_input" ||
    userRole === "staff" ||
    userRole === "warehouse";

  const queryClient = useQueryClient();
  const [subTab, setSubTab] = useState<ProductionSubTab>(
    canWriteProduction ? "input" : "dashboard"
  );
  const [mappingDialogOpen, setMappingDialogOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const { data: baseStockSummary } = useQuery({
    queryKey: ["base-cake-stock", "all", "all"],
    queryFn: () => getBaseCakeStock(),
    staleTime: 30_000,
  });

  const deficitCount = baseStockSummary?.summary?.deficit_count ?? 0;

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Header (Hidden redundant title on mobile since DashboardHeader displays Produksi) */}
      <div className="flex items-center justify-between gap-2.5">
        <div className="hidden sm:block">
          <h2 className="text-base sm:text-lg font-bold tracking-tight text-[var(--ledger-ink)]">
            Catatan Produksi Dapur
          </h2>
          <p className="text-xs text-[var(--ledger-muted)]">
            Catat hasil baking, dekorasi kue, reject, stok base cake, dan rekap produksi mingguan.
          </p>
        </div>

        {canManageCatalog && (
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 ml-auto">
            <Button
              type="button"
              variant="outline"
              onClick={() => setImportOpen(true)}
              className="ledger-press h-9 sm:h-10 px-2.5 sm:px-3.5 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold gap-1.5 text-[var(--ledger-ink)]"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--brand-accent-ink)]" />
              <span>Impor Sheet</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setMappingDialogOpen(true)}
              className="ledger-press h-9 sm:h-10 px-2.5 sm:px-3.5 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold gap-1.5 text-[var(--ledger-ink)]"
            >
              <CakeSlice className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--brand-accent-ink)]" />
              <span className="sm:hidden">Mapping</span>
              <span className="hidden sm:inline">Mapping &amp; Sync Katalog</span>
            </Button>
          </div>
        )}
      </div>

      {/* Sub-Tabs (Reflows evenly on mobile; inline strip on tablet/desktop) */}
      <div
        role="tablist"
        aria-label="Navigasi modul Catatan Produksi"
        className={cn(
          "grid sm:inline-flex gap-1.5 sm:gap-2 p-1 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/70",
          canWriteProduction ? "grid-cols-3" : "grid-cols-2"
        )}
      >
        {canWriteProduction && (
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "input"}
            onClick={() => setSubTab("input")}
            className={cn(
              "ledger-press min-h-[44px] px-2.5 sm:px-4 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
              subTab === "input"
                ? "bg-[var(--brand-accent)] text-white shadow-xs"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]/70"
            )}
          >
            <ClipboardCheck className="w-4 h-4 shrink-0" />
            <span className="truncate">Input</span>
            <span className="hidden sm:inline">Produksi</span>
          </button>
        )}

        <button
          type="button"
          role="tab"
          aria-selected={subTab === "base-stock"}
          onClick={() => setSubTab("base-stock")}
          className={cn(
            "ledger-press min-h-[44px] px-2.5 sm:px-4 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
            subTab === "base-stock"
              ? "bg-[var(--brand-accent)] text-white shadow-xs"
              : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]/70"
          )}
        >
          <Boxes className="w-4 h-4 shrink-0" />
          <span className="truncate">Stok Base</span>
          {/* Reserve compact badge width cleanly to avoid layout shift when query settles */}
          <span
            aria-hidden={deficitCount === 0}
            className={cn(
              "inline-flex min-w-[18px] h-[18px] px-1 items-center justify-center rounded-full text-[10px] font-bold tabular-nums transition-opacity",
              deficitCount > 0
                ? subTab === "base-stock"
                  ? "bg-white/20 text-white opacity-100"
                  : "bg-[var(--signal-unpaid)] text-white opacity-100"
                : "w-0 min-w-0 px-0 overflow-hidden opacity-0"
            )}
          >
            {deficitCount > 0 ? deficitCount : ""}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === "dashboard"}
          onClick={() => setSubTab("dashboard")}
          className={cn(
            "ledger-press min-h-[44px] px-2.5 sm:px-4 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
            subTab === "dashboard"
              ? "bg-[var(--brand-accent)] text-white shadow-xs"
              : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]/70"
          )}
        >
          <BarChart3 className="w-4 h-4 shrink-0" />
          <span className="truncate">Rekap</span>
          <span className="hidden sm:inline">&amp; Dashboard</span>
        </button>
      </div>

      {/* Active Sub-View */}
      {subTab === "input" && canWriteProduction && (
        <ProductionInputView
          canEditPastDates={canManageCatalog}
          defaultActorName={defaultActorName}
        />
      )}

      {(subTab === "base-stock" || (!canWriteProduction && subTab === "input")) && (
        <BaseCakeStockView canEditStock={canWriteProduction} />
      )}

      {subTab === "dashboard" && (
        <ProductionDashboardView defaultMonth={defaultMonth} defaultYear={defaultYear} />
      )}

      {canManageCatalog && (
        <>
          <CustomCakeMappingsDialog
            open={mappingDialogOpen}
            onOpenChange={setMappingDialogOpen}
          />
          <SpreadsheetImportDialog
            mode="production"
            open={importOpen}
            onOpenChange={setImportOpen}
            onSuccess={() => {
              queryClient.invalidateQueries({ queryKey: ["production-entries"] });
              queryClient.invalidateQueries({ queryKey: ["production-batches"] });
              queryClient.invalidateQueries({ queryKey: ["production-dashboard"] });
              queryClient.invalidateQueries({ queryKey: ["production-catalog"] });
              queryClient.invalidateQueries({ queryKey: ["base-cake-stock"] });
            }}
          />
        </>
      )}
    </div>
  );
};
