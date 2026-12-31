import React from "react";
import { cn } from "@/lib/utils";
import { isTabAllowedForRole } from "@/lib/roleAccess";
import {
  BookOpen,
  Boxes,
  PackageCheck,
  Sparkles,
  Store,
  type LucideIcon,
} from "lucide-react";

export type CatalogSubTab =
  | "master"
  | "steward"
  | "menus"
  | "suppliers"
  | "supplier-detail"
  | "inventaris";

export interface CatalogHubViewProps {
  activeSubTab: CatalogSubTab;
  onSubTabChange: (tab: CatalogSubTab) => void;
  userRole?: string | null;
  children: React.ReactNode;
}

export const CatalogHubView: React.FC<CatalogHubViewProps> = ({
  activeSubTab,
  onSubTabChange,
  userRole,
  children,
}) => {
  const role = userRole || "admin";
  const isSupplierActive =
    activeSubTab === "suppliers" || activeSubTab === "supplier-detail";

  const tabs: Array<{
    id: Exclude<CatalogSubTab, "supplier-detail">;
    label: string;
    mobileLabel: string;
    icon: LucideIcon;
    iconCls: string;
    activeCls: string;
    isActive: boolean;
  }> = [
    {
      id: "master" as const,
      label: "Item & Satuan",
      mobileLabel: "Item",
      icon: PackageCheck,
      iconCls: "text-[var(--brand-accent-ink)]",
      activeCls: "border-[var(--brand-accent-ink)] text-[var(--ledger-ink)]",
      isActive: activeSubTab === "master",
    },
    {
      id: "menus" as const,
      label: "Menu & Resep HPP",
      mobileLabel: "Menu HPP",
      icon: BookOpen,
      iconCls: "text-[var(--signal-cleared)]",
      activeCls: "border-[var(--signal-cleared)] text-[var(--ledger-ink)]",
      isActive: activeSubTab === "menus",
    },
    {
      id: "suppliers" as const,
      label: "Supplier & Toko",
      mobileLabel: "Supplier",
      icon: Store,
      iconCls: "text-[var(--signal-dp)]",
      activeCls: "border-[var(--signal-dp)] text-[var(--ledger-ink)]",
      isActive: isSupplierActive,
    },
    {
      id: "inventaris" as const,
      label: "Inventaris Aset",
      mobileLabel: "Aset",
      icon: Boxes,
      iconCls: "text-[var(--signal-talangan)]",
      activeCls: "border-[var(--signal-talangan)] text-[var(--ledger-ink)]",
      isActive: activeSubTab === "inventaris",
    },
    {
      id: "steward" as const,
      label: "AI Steward",
      mobileLabel: "Steward",
      icon: Sparkles,
      iconCls: "text-[var(--brand-accent-ink)]",
      activeCls: "border-[var(--brand-accent-ink)] text-[var(--ledger-ink)]",
      isActive: activeSubTab === "steward",
    },
  ].filter((t) => isTabAllowedForRole(role, t.id));

  return (
    <div className="space-y-2.5 sm:space-y-3.5">
      {/* Editorial Hairline Sub-Navigation */}
      {tabs.length > 1 && (
        <div className="border-b border-[color:var(--ledger-hairline)]">
          <nav
            aria-label="Sub-navigasi katalog dan margin"
            className="flex items-center gap-0.5 sm:gap-1 overflow-x-auto no-scrollbar -mb-px"
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onSubTabChange(tab.id)}
                  aria-current={tab.isActive ? "page" : undefined}
                  className={cn(
                    "inline-flex items-center gap-1.5 px-2.5 min-h-[42px] sm:min-h-[38px] text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-t-md",
                    tab.isActive
                      ? tab.activeCls
                      : "border-transparent text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                  )}
                >
                  <Icon className={cn("w-3.5 h-3.5 shrink-0", tab.iconCls)} />
                  <span className="sm:hidden">{tab.mobileLabel}</span>
                  <span className="hidden sm:inline">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      )}

      {/* Main Content Area */}
      <div className="min-h-0">{children}</div>
    </div>
  );
};
