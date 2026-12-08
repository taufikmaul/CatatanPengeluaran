import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, FileSpreadsheet, History, Tags } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SpreadsheetImportDialog } from "@/components/common/SpreadsheetImportDialog";
import { StorefrontOpnameDailyView } from "./StorefrontOpnameDailyView";
import { StorefrontOpnameHistoryView } from "./StorefrontOpnameHistoryView";
import { StorefrontSkuCatalogView } from "./StorefrontSkuCatalogView";
import { getTodayIsoLocal } from "./opnameUtils";

export interface StorefrontOpnameTabProps {
  userRole: string;
  defaultActorName: string;
}

type OpnameSubTab = "daily" | "history" | "skus";

export const StorefrontOpnameTab: React.FC<StorefrontOpnameTabProps> = ({
  userRole,
  defaultActorName,
}) => {
  const queryClient = useQueryClient();
  const canManageCatalog = userRole === "admin" || userRole === "admin_input" || !userRole;
  const [subTab, setSubTab] = useState<OpnameSubTab>("daily");
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIsoLocal());
  const [importOpen, setImportOpen] = useState(false);

  const handleOpenHistoryDate = (opnameDate: string) => {
    setSelectedDate(opnameDate);
    setSubTab("daily");
  };

  const tabCols = canManageCatalog ? "grid-cols-3" : "grid-cols-2";

  return (
    <div className="space-y-2.5 sm:space-y-4 min-w-0">
      {/* Compact Header: pada mobile/tablet (<lg) langsung sub-tab karena sidebar+breadcrumb sudah menampilkan nama modul; pada lg+ tampilkan judul sebaris */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 lg:pb-2.5 lg:border-b lg:border-[var(--ledger-hairline)]">
        <div className="hidden lg:block space-y-0.5 min-w-0">
          <h1 className="text-lg font-bold tracking-tight text-[var(--ledger-ink)] truncate">
            Opname Etalase Harian
          </h1>
          <p className="text-xs text-[var(--ledger-muted)]">
            Hitung stok closing fisik showcase harian, catat retur, dan pantau selisih otomatis.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
          {canManageCatalog && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setImportOpen(true)}
              className="ledger-press min-h-[44px] lg:min-h-[40px] rounded-xl border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold gap-1.5 text-[var(--ledger-ink)] self-start sm:self-auto"
            >
              <FileSpreadsheet className="w-4 h-4 text-[var(--brand-accent-ink)] shrink-0" />
              <span>Impor Sheet</span>
            </Button>
          )}

          <div
            role="tablist"
            aria-label="Navigasi modul opname etalase"
            className={cn(
              "grid w-full lg:inline-grid lg:w-auto gap-1 p-1 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-recessed)] shrink-0",
              tabCols
            )}
          >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "daily"}
            onClick={() => setSubTab("daily")}
            className={cn(
              "ledger-press min-h-[44px] lg:min-h-[40px] px-2.5 sm:px-3.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
              subTab === "daily"
                ? "bg-[var(--brand-accent)] text-white shadow-xs"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]/70"
            )}
          >
            <ClipboardCheck className="w-4 h-4 shrink-0" />
            <span>Input</span>
            <span className="hidden sm:inline">Harian</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={subTab === "history"}
            onClick={() => setSubTab("history")}
            className={cn(
              "ledger-press min-h-[44px] lg:min-h-[40px] px-2.5 sm:px-3.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
              subTab === "history"
                ? "bg-[var(--brand-accent)] text-white shadow-xs"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]/70"
            )}
          >
            <History className="w-4 h-4 shrink-0" />
            <span>Riwayat</span>
          </button>

          {canManageCatalog && (
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "skus"}
              onClick={() => setSubTab("skus")}
              className={cn(
                "ledger-press min-h-[44px] lg:min-h-[40px] px-2.5 sm:px-3.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                subTab === "skus"
                  ? "bg-[var(--brand-accent)] text-white shadow-xs"
                  : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]/70"
              )}
            >
              <Tags className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">Kelola</span>
              <span>SKU</span>
            </button>
          )}
          </div>
        </div>
      </div>

      {/* Active Sub-view */}
      {subTab === "daily" && (
        <StorefrontOpnameDailyView
          opnameDate={selectedDate}
          onChangeDate={setSelectedDate}
          canEditPastDates={canManageCatalog}
          defaultActorName={defaultActorName}
        />
      )}

      {subTab === "history" && (
        <StorefrontOpnameHistoryView onOpenDate={handleOpenHistoryDate} />
      )}

      {subTab === "skus" && canManageCatalog && (
        <StorefrontSkuCatalogView canManageSkus={canManageCatalog} />
      )}

      {canManageCatalog && (
        <SpreadsheetImportDialog
          mode="opname"
          open={importOpen}
          onOpenChange={setImportOpen}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ["storefront-opname-daily"] });
            queryClient.invalidateQueries({ queryKey: ["storefront-opname-history"] });
            queryClient.invalidateQueries({ queryKey: ["storefront-skus"] });
          }}
        />
      )}
    </div>
  );
};
