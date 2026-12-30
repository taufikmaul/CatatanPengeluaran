import React from "react";
import {
  Boxes,
  ChefHat,
  ClipboardCheck,
  LayoutDashboard,
  PackageCheck,
  Plus,
  QrCode,
  ReceiptText,
  Scale,
  ShoppingBag,
  ShoppingBasket,
  Store,
  Wallet,
  CalendarClock,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { DashboardTab, SelectableDashboardTab } from "./dashboard-sidebar";

interface MobileNavAction {
  id: string;
  label: string;
  icon: LucideIcon;
  isActive: boolean;
  isFeatured?: boolean;
  badgeCount?: number;
  onClick: () => void;
}

export interface MobileBottomNavProps {
  activeTab: DashboardTab;
  userRole?: string | null;
  pendingApprovalCount?: number;
  purchasingReadyCount?: number;
  unpaidCount?: number;
  reimbursePendingCount?: number;
  onTabChange: (tab: SelectableDashboardTab) => void;
  onOpenQrScanner?: () => void;
  onOpenAddExpense?: () => void;
}

/**
 * Navigasi bawah sticky khusus layar mobile (< 768px) agar setiap tipe user
 * bisa menjangkau halaman utamanya dengan satu ketukan jempol.
 */
export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  userRole,
  pendingApprovalCount = 0,
  purchasingReadyCount = 0,
  unpaidCount = 0,
  onTabChange,
  onOpenQrScanner,
  onOpenAddExpense,
}) => {
  const role = userRole || "admin";

  const actions: MobileNavAction[] = (() => {
    if (role === "staff") {
      return [
        {
          id: "stok-bahan",
          label: "Rak & Stok",
          icon: Boxes,
          isActive: activeTab === "stok-bahan",
          onClick: () => onTabChange("stok-bahan"),
        },
        {
          id: "requests",
          label: "Request",
          icon: ShoppingBag,
          isActive: activeTab === "requests" || activeTab === "gudang",
          onClick: () => onTabChange("requests"),
        },
        {
          id: "scan-qr",
          label: "Scan QR",
          icon: QrCode,
          isActive: false,
          isFeatured: true,
          onClick: () => onOpenQrScanner?.(),
        },
        {
          id: "produksi",
          label: "Produksi",
          icon: ChefHat,
          isActive: activeTab === "produksi",
          onClick: () => onTabChange("produksi"),
        },
        {
          id: "opname-etalase",
          label: "Opname",
          icon: ClipboardCheck,
          isActive: activeTab === "opname-etalase",
          onClick: () => onTabChange("opname-etalase"),
        },
      ];
    }

    if (role === "manager") {
      return [
        {
          id: "stok-bahan",
          label: "Rak & QR",
          icon: Boxes,
          isActive: activeTab === "stok-bahan",
          onClick: () => onTabChange("stok-bahan"),
        },
        {
          id: "requests",
          label: "Request",
          icon: ShoppingBag,
          isActive: activeTab === "requests" || activeTab === "gudang",
          onClick: () => onTabChange("requests"),
        },
        {
          id: "scan-qr",
          label: "Scan QR",
          icon: QrCode,
          isActive: false,
          isFeatured: true,
          onClick: () => onOpenQrScanner?.(),
        },
        {
          id: "produksi",
          label: "Produksi",
          icon: ChefHat,
          isActive: activeTab === "produksi" || activeTab === "opname-etalase",
          onClick: () => onTabChange("produksi"),
        },
        {
          id: "master",
          label: "Katalog",
          icon: Store,
          isActive: activeTab === "master" || activeTab === "menus" || activeTab === "inventaris",
          onClick: () => onTabChange("master"),
        },
      ];
    }

    if (role === "warehouse") {
      return [
        {
          id: "gudang",
          label: "Gudang",
          icon: PackageCheck,
          isActive: activeTab === "gudang",
          onClick: () => onTabChange("gudang"),
        },
        {
          id: "stok-bahan",
          label: "Rak & Stok",
          icon: Boxes,
          isActive: activeTab === "stok-bahan",
          onClick: () => onTabChange("stok-bahan"),
        },
        {
          id: "scan-qr",
          label: "Scan QR",
          icon: QrCode,
          isActive: false,
          isFeatured: true,
          onClick: () => onOpenQrScanner?.(),
        },
        {
          id: "produksi",
          label: "Produksi",
          icon: ChefHat,
          isActive: activeTab === "produksi" || activeTab === "opname-etalase",
          onClick: () => onTabChange("produksi"),
        },
        {
          id: "inventaris",
          label: "Aset",
          icon: Store,
          isActive: activeTab === "inventaris" || activeTab === "master",
          onClick: () => onTabChange("inventaris"),
        },
      ];
    }

    if (role === "purchasing") {
      return [
        {
          id: "purchasing",
          label: "Purchasing",
          icon: ShoppingBasket,
          isActive: activeTab === "purchasing",
          badgeCount: purchasingReadyCount,
          onClick: () => onTabChange("purchasing"),
        },
        {
          id: "requests",
          label: "Request",
          icon: ShoppingBag,
          isActive: activeTab === "requests",
          onClick: () => onTabChange("requests"),
        },
        {
          id: "suppliers",
          label: "Vendor",
          icon: Store,
          isActive: activeTab === "suppliers" || activeTab === "supplier-detail",
          onClick: () => onTabChange("suppliers"),
        },
        {
          id: "stok-bahan",
          label: "Stok",
          icon: Boxes,
          isActive: activeTab === "stok-bahan" || activeTab === "master",
          onClick: () => onTabChange("stok-bahan"),
        },
        {
          id: "transactions",
          label: "Transaksi",
          icon: ReceiptText,
          isActive:
            activeTab === "transactions" ||
            activeTab === "unpaid" ||
            activeTab === "talangan",
          onClick: () => onTabChange("transactions"),
        },
      ];
    }

    if (role === "admin_input") {
      return [
        {
          id: "transactions",
          label: "Transaksi",
          icon: ReceiptText,
          isActive: activeTab === "transactions",
          onClick: () => onTabChange("transactions"),
        },
        {
          id: "incoming",
          label: "Kas Masuk",
          icon: Wallet,
          isActive: activeTab === "incoming",
          onClick: () => onTabChange("incoming"),
        },
        {
          id: "add-expense",
          label: "Catat",
          icon: Plus,
          isActive: false,
          isFeatured: true,
          onClick: () => onOpenAddExpense?.(),
        },
        {
          id: "requests",
          label: "Request",
          icon: ShoppingBag,
          isActive: activeTab === "requests",
          onClick: () => onTabChange("requests"),
        },
        {
          id: "menus",
          label: "Produk",
          icon: Store,
          isActive: activeTab === "menus" || activeTab === "inventaris",
          onClick: () => onTabChange("menus"),
        },
      ];
    }

    if (role === "accountant") {
      return [
        {
          id: "accounting",
          label: "Akuntansi",
          icon: Scale,
          isActive: activeTab === "accounting",
          onClick: () => onTabChange("accounting"),
        },
        {
          id: "transactions",
          label: "Transaksi",
          icon: ReceiptText,
          isActive:
            activeTab === "transactions" ||
            activeTab === "incoming" ||
            activeTab === "talangan" ||
            activeTab === "tukar-cash-ongkir" ||
            activeTab === "bank-transfers" ||
            activeTab === "transaksi-lanjutan",
          onClick: () => onTabChange("transactions"),
        },
        {
          id: "unpaid",
          label: "Tempo",
          icon: CalendarClock,
          isActive: activeTab === "unpaid",
          badgeCount: unpaidCount,
          onClick: () => onTabChange("unpaid"),
        },
        {
          id: "laporan-umum",
          label: "Laporan",
          icon: LayoutDashboard,
          isActive: activeTab === "laporan-umum",
          onClick: () => onTabChange("laporan-umum"),
        },
        {
          id: "suppliers",
          label: "Supplier",
          icon: Store,
          isActive:
            activeTab === "suppliers" ||
            activeTab === "supplier-detail" ||
            activeTab === "master" ||
            activeTab === "menus" ||
            activeTab === "inventaris",
          onClick: () => onTabChange("suppliers"),
        },
      ];
    }

    // Owner / Admin
    return [
      {
        id: "overview",
        label: "Overview",
        icon: LayoutDashboard,
        isActive: activeTab === "overview",
        onClick: () => onTabChange("overview"),
      },
      {
        id: "approval",
        label: "Approval",
        icon: ShoppingBag,
        isActive:
          activeTab === "approval" ||
          activeTab === "requests" ||
          activeTab === "purchasing" ||
          activeTab === "gudang",
        badgeCount: pendingApprovalCount,
        onClick: () => onTabChange("approval"),
      },
      {
        id: "stok-bahan",
        label: "Rak QR",
        icon: Boxes,
        isActive: activeTab === "stok-bahan" || activeTab === "produksi",
        onClick: () => onTabChange("stok-bahan"),
      },
      {
        id: "accounting",
        label: "Akuntansi",
        icon: Scale,
        isActive:
          activeTab === "accounting" ||
          activeTab === "laporan-umum" ||
          activeTab === "transactions" ||
          activeTab === "unpaid" ||
          activeTab === "talangan",
        badgeCount: unpaidCount,
        onClick: () => onTabChange("accounting"),
      },
      {
        id: "users",
        label: "Staf",
        icon: Users,
        isActive: activeTab === "users" || activeTab === "config",
        onClick: () => onTabChange("users"),
      },
    ];
  })();

  return (
    <nav
      aria-label="Navigasi cepat mobile"
      className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]/95 backdrop-blur-md"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="grid grid-cols-5 items-stretch h-16 px-1">
        {actions.map((item) => {
          const Icon = item.icon;
          const badge = item.badgeCount || 0;
          if (item.isFeatured) {
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                aria-label={item.label}
                className="flex flex-col items-center justify-center gap-0.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl"
              >
                <span className="inline-flex h-9 w-12 items-center justify-center rounded-xl bg-[var(--brand-accent)] text-white shadow-sm active:scale-95 transition-transform">
                  <Icon className="w-4 h-4" />
                </span>
                <span className="text-[10.5px] font-bold text-[var(--brand-accent-ink)] leading-none">
                  {item.label}
                </span>
              </button>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              aria-current={item.isActive ? "page" : undefined}
              className={cn(
                "relative flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                item.isActive
                  ? "text-[var(--brand-accent-ink)] font-bold"
                  : "text-[var(--ledger-muted)] font-medium hover:text-[var(--ledger-ink)]"
              )}
            >
              {item.isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 inset-x-4 h-[2.5px] rounded-b-full bg-[var(--brand-accent-ink)]"
                />
              )}
              <span className="relative inline-flex items-center justify-center">
                <Icon className="w-4 h-4 shrink-0" strokeWidth={item.isActive ? 2.2 : 1.8} />
                {badge > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 h-4 min-w-[16px] px-1 rounded-full bg-[var(--signal-unpaid)] text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </span>
              <span className="text-[10.5px] leading-none truncate max-w-full">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
