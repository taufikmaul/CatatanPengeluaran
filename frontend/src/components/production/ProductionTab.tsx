import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getBaseCakeStock } from "@/lib/api";
import { ProductionInputView } from "./ProductionInputView";
import { BaseCakeStockView } from "./BaseCakeStockView";
import { ProductionDashboardView } from "./ProductionDashboardView";
import { CustomCakeMappingsDialog } from "@/components/menu/CustomCakeMappingsDialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BarChart3, Boxes, CakeSlice, ClipboardCheck } from "lucide-react";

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

  const [subTab, setSubTab] = useState<ProductionSubTab>(
    canWriteProduction ? "input" : "dashboard"
  );
  const [mappingDialogOpen, setMappingDialogOpen] = useState(false);

  const { data: baseStockSummary } = useQuery({
    queryKey: ["base-cake-stock", "all", "all"],
    queryFn: () => getBaseCakeStock(),
    staleTime: 30_000,
  });

  const deficitCount = baseStockSummary?.summary?.deficit_count ?? 0;

  return (
    <div className="space-y-4">
      {/* Header & Sub-Tab Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-[var(--ledger-ink)]">
            Catatan Produksi Dapur
          </h2>
          <p className="text-xs text-[var(--ledger-muted)]">
            Catat hasil baking, dekorasi kue, reject, pantau stok base cake, dan lihat rekap produksi mingguan.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManageCatalog && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMappingDialogOpen(true)}
              className="h-10 rounded-lg text-xs font-semibold gap-1.5 bg-[var(--ledger-surface)]"
            >
              <CakeSlice className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
              <span>Mapping &amp; Sync Katalog</span>
            </Button>
          )}
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[color:var(--ledger-hairline)] pb-3" role="tablist">
        {canWriteProduction && (
          <Button
            type="button"
            role="tab"
            aria-selected={subTab === "input"}
            variant={subTab === "input" ? "default" : "outline"}
            onClick={() => setSubTab("input")}
            className="h-11 px-4 text-xs font-semibold gap-2"
          >
            <ClipboardCheck className="w-4 h-4" />
            <span>Input Produksi</span>
          </Button>
        )}

        <Button
          type="button"
          role="tab"
          aria-selected={subTab === "base-stock"}
          variant={subTab === "base-stock" ? "default" : "outline"}
          onClick={() => setSubTab("base-stock")}
          className="h-11 px-4 text-xs font-semibold gap-2"
        >
          <Boxes className="w-4 h-4" />
          <span>Stok Base Cake</span>
          {deficitCount > 0 && (
            <Badge className="ml-0.5 px-1.5 py-0 text-[10px] bg-rose-600 text-white border-0 tabular-nums">
              {deficitCount}
            </Badge>
          )}
        </Button>

        <Button
          type="button"
          role="tab"
          aria-selected={subTab === "dashboard"}
          variant={subTab === "dashboard" ? "default" : "outline"}
          onClick={() => setSubTab("dashboard")}
          className="h-11 px-4 text-xs font-semibold gap-2"
        >
          <BarChart3 className="w-4 h-4" />
          <span>Dashboard &amp; Rekap</span>
        </Button>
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
        <CustomCakeMappingsDialog
          open={mappingDialogOpen}
          onOpenChange={setMappingDialogOpen}
        />
      )}
    </div>
  );
};
