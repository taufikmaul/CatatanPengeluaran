import React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ShoppingBag,
  ShieldCheck,
  ShoppingBasket,
  Truck,
  Plus,
  ArrowRight,
  CheckCircle2,
  Clock,
  Package,
} from "lucide-react";

export type ProcurementStage = "requests" | "approval" | "purchasing" | "gudang";

export interface UnifiedProcurementHubProps {
  activeStage: ProcurementStage;
  onStageChange: (stage: ProcurementStage) => void;
  onOpenCreateRequest?: () => void;
  pendingApprovalCount?: number;
  purchasingReadyCount?: number;
  userRole?: string | null;
  children: React.ReactNode;
}

export const UnifiedProcurementHub: React.FC<UnifiedProcurementHubProps> = ({
  activeStage,
  onStageChange,
  onOpenCreateRequest,
  pendingApprovalCount = 0,
  purchasingReadyCount = 0,
  userRole,
  children,
}) => {
  const isStaff = userRole === "staff";
  const isManager = userRole === "manager";
  const isWarehouse = userRole === "warehouse";
  const isPurchasing = userRole === "purchasing";
  const isOwner = !userRole || userRole === "admin";
  const isAdminInput = userRole === "admin_input";

  return (
    <div className="space-y-3">
      {/* Stepper Pipeline Navigation & Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-1 p-1 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] rounded-xl overflow-x-auto no-scrollbar">
          {/* Step 1: Pengajuan Staf */}
        <Button
          variant={activeStage === "requests" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => onStageChange("requests")}
          className={`h-9 rounded-lg text-xs font-semibold gap-1.5 shrink-0 transition-colors ${
            activeStage === "requests"
              ? "bg-[var(--ledger-surface)] text-[var(--signal-dp)] shadow-2xs border border-[var(--signal-dp-border)]"
              : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
          }`}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border border-[var(--signal-dp-border)] text-[10px] font-bold">
            1
          </span>
          <span>Pengajuan Belanja</span>
        </Button>

        <ArrowRight className="w-3.5 h-3.5 text-[var(--ledger-muted)] opacity-50 shrink-0 hidden md:block" />

        {/* Step 2: Approval Belanja */}
        {(isOwner || isAdminInput) && (
          <>
            <Button
              variant={activeStage === "approval" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => onStageChange("approval")}
              className={`h-9 rounded-lg text-xs font-semibold gap-1.5 shrink-0 transition-colors ${
                activeStage === "approval"
                  ? "bg-[var(--ledger-surface)] text-[var(--brand-soft-ink)] shadow-2xs border border-[var(--brand-soft-border)]"
                  : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              }`}
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border border-[var(--brand-soft-border)] text-[10px] font-bold">
                2
              </span>
              <span>Approval Owner</span>
              {pendingApprovalCount > 0 && (
                <Badge className="ml-1 text-[10px] px-1.5 py-0 bg-[#9A5A0A] text-white dark:bg-[#F2B45A] dark:text-[#181C24] font-bold rounded-full border-none">
                  {pendingApprovalCount}
                </Badge>
              )}
            </Button>

            <ArrowRight className="w-3.5 h-3.5 text-[var(--ledger-muted)] opacity-50 shrink-0 hidden md:block" />
          </>
        )}

        {/* Step 3: Pemesanan Supplier (Purchasing Orders) */}
        {(isOwner || isPurchasing) && (
          <>
            <Button
              variant={activeStage === "purchasing" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => onStageChange("purchasing")}
              className={`h-9 rounded-lg text-xs font-semibold gap-1.5 shrink-0 transition-colors ${
                activeStage === "purchasing"
                  ? "bg-[var(--ledger-surface)] text-[var(--signal-transfer)] shadow-2xs border border-[var(--signal-transfer-border)]"
                  : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              }`}
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border border-[var(--signal-transfer-border)] text-[10px] font-bold">
                3
              </span>
              <span>Pemesanan (PO)</span>
              {purchasingReadyCount > 0 && (
                <Badge className="ml-1 text-[10px] px-1.5 py-0 bg-[var(--brand-accent)] text-white font-bold rounded-full border-none">
                  {purchasingReadyCount}
                </Badge>
              )}
            </Button>

            <ArrowRight className="w-3.5 h-3.5 text-[var(--ledger-muted)] opacity-50 shrink-0 hidden md:block" />
          </>
        )}

        {/* Step 4: Penerimaan Gudang */}
        {(isOwner || isManager || isWarehouse || isStaff || isAdminInput) && (
          <Button
            variant={activeStage === "gudang" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => onStageChange("gudang")}
            className={`h-9 rounded-lg text-xs font-semibold gap-1.5 shrink-0 transition-colors ${
              activeStage === "gudang"
                ? "bg-[var(--ledger-surface)] text-[var(--signal-talangan)] shadow-2xs border border-[var(--signal-talangan-border)]"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)] border border-[var(--signal-talangan-border)] text-[10px] font-bold">
              4
            </span>
            <span>Terima di Gudang</span>
          </Button>
        )}
      </div>

      {/* Quick Action Button */}
      {onOpenCreateRequest && (
        <div className="flex items-center gap-2 shrink-0">
          <Button
            onClick={onOpenCreateRequest}
            size="sm"
            className="h-9 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold gap-1.5 text-xs px-3.5 ledger-press"
          >
            <Plus className="w-4 h-4" />
            <span>Minta Belanja Baru</span>
          </Button>
        </div>
      )}
    </div>

      {/* Main Content Area */}
      <div className="min-h-[450px]">
        {children}
      </div>
    </div>
  );
};
