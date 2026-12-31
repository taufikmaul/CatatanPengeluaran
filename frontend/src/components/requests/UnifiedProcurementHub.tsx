import React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowRight, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { isTabAllowedForRole } from "@/lib/roleAccess";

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
  const role = userRole || "admin";

  const stages = [
    {
      id: "requests" as ProcurementStage,
      num: "1",
      label: "Pengajuan Belanja",
      mobileLabel: "Pengajuan",
      activeCls:
        "bg-[var(--ledger-surface)] text-[var(--signal-dp)] shadow-2xs border border-[var(--signal-dp-border)]",
      numCls:
        "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)]",
      badgeCount: 0,
      badgeCls: "",
    },
    {
      id: "approval" as ProcurementStage,
      num: "2",
      label: "Approval Owner",
      mobileLabel: "Approval",
      activeCls:
        "bg-[var(--ledger-surface)] text-[var(--brand-soft-ink)] shadow-2xs border border-[var(--brand-soft-border)]",
      numCls:
        "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border-[var(--brand-soft-border)]",
      badgeCount: pendingApprovalCount,
      badgeCls: "bg-[#9A5A0A] text-white dark:bg-[#F2B45A] dark:text-[#181C24]",
    },
    {
      id: "purchasing" as ProcurementStage,
      num: "3",
      label: "Pemesanan (PO)",
      mobileLabel: "Order PO",
      activeCls:
        "bg-[var(--ledger-surface)] text-[var(--signal-transfer)] shadow-2xs border border-[var(--signal-transfer-border)]",
      numCls:
        "bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border-[var(--signal-transfer-border)]",
      badgeCount: purchasingReadyCount,
      badgeCls: "bg-[var(--brand-accent)] text-white",
    },
    {
      id: "gudang" as ProcurementStage,
      num: "4",
      label: "Terima di Gudang",
      mobileLabel: "Gudang",
      activeCls:
        "bg-[var(--ledger-surface)] text-[var(--signal-talangan)] shadow-2xs border border-[var(--signal-talangan-border)]",
      numCls:
        "bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)] border-[var(--signal-talangan-border)]",
      badgeCount: 0,
      badgeCls: "",
    },
  ].filter((st) => isTabAllowedForRole(role, st.id));

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {/* Stepper Pipeline Navigation & Action */}
      {stages.length > 1 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <nav
            aria-label="Tahapan alur pengadaan"
            className="flex items-center gap-1 p-1 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] rounded-xl overflow-x-auto no-scrollbar"
          >
            {stages.map((st, idx) => {
              const isActive = activeStage === st.id;
              return (
                <React.Fragment key={st.id}>
                  <button
                    type="button"
                    onClick={() => onStageChange(st.id)}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "ledger-press flex-1 sm:flex-initial min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isActive
                        ? st.activeCls
                        : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-4.5 w-4.5 sm:h-5 sm:w-5 items-center justify-center rounded-full border text-[10px] font-bold shrink-0",
                        st.numCls
                      )}
                    >
                      {st.num}
                    </span>
                    <span className="sm:hidden">{st.mobileLabel}</span>
                    <span className="hidden sm:inline">{st.label}</span>
                    {st.badgeCount > 0 && (
                      <Badge
                        className={cn(
                          "ml-0.5 text-[10px] px-1.5 py-0 font-bold rounded-full border-none",
                          st.badgeCls
                        )}
                      >
                        {st.badgeCount}
                      </Badge>
                    )}
                  </button>
                  {idx < stages.length - 1 && (
                    <ArrowRight className="w-3.5 h-3.5 text-[var(--ledger-muted)] opacity-50 shrink-0 hidden md:block" />
                  )}
                </React.Fragment>
              );
            })}
          </nav>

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
      )}

      {/* Main Content Area */}
      <div className="min-h-[380px] sm:min-h-[450px]">{children}</div>
    </div>
  );
};
