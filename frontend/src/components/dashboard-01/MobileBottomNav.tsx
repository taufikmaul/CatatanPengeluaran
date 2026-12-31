import React from "react";
import {
  Boxes,
  CalendarClock,
  ChefHat,
  ClipboardCheck,
  HandCoins,
  LayoutDashboard,
  LayoutGrid,
  PackageCheck,
  Plus,
  QrCode,
  ReceiptText,
  Scale,
  ShieldCheck,
  ShoppingBag,
  ShoppingBasket,
  Store,
  Wallet,
  Wrench,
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
  isMoreOpen?: boolean;
  onOpenMoreMenu?: () => void;
  onTabChange: (tab: SelectableDashboardTab) => void;
  onOpenQrScanner?: () => void;
  onOpenAddExpense?: () => void;
}

/**
 * Navigasi bawah sticky khusus layar mobile (< 768px) dengan 4 aksi utama sesuai peran
 * ditambah slot ke-5 "Lainnya" (bottom-sheet Sub-Menu lengkap).
 */
export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  userRole,
  pendingApprovalCount = 0,
  purchasingReadyCount = 0,
  unpaidCount = 0,
  reimbursePendingCount = 0,
  isMoreOpen = false,
  onOpenMoreMenu,
  onTabChange,
  onOpenQrScanner,
  onOpenAddExpense,
}) => {
  const role = userRole || "admin";

  const actions: MobileNavAction[] = (() => {
    // 1. Staff Biasa (Dapur & Outlet) -> Beranda: /stok-bahan
    if (role === "staff") {
      const isSecondaryTab = [
        "gudang",
        "opname-etalase",
        "master",
        "menus",
        "inventaris",
      ].includes(activeTab);

      return [
        {
          id: "stok-bahan",
          label: "Rak & Stok",
          icon: Boxes,
          isActive: !isMoreOpen && activeTab === "stok-bahan",
          onClick: () => onTabChange("stok-bahan"),
        },
        {
          id: "produksi",
          label: "Produksi",
          icon: ChefHat,
          isActive: !isMoreOpen && activeTab === "produksi",
          onClick: () => onTabChange("produksi"),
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
          id: "requests",
          label: "Belanja",
          icon: ShoppingBag,
          isActive: !isMoreOpen && activeTab === "requests",
          onClick: () => onTabChange("requests"),
        },
        {
          id: "more-menu",
          label: "Lainnya",
          icon: LayoutGrid,
          isActive: isMoreOpen || isSecondaryTab,
          onClick: () => onOpenMoreMenu?.(),
        },
      ];
    }

    // 2. Staff Manager (Supervisi Rak, Etalase & Pengadaan) -> Beranda: /stok-bahan
    if (role === "manager") {
      const isProcurementSub =
        activeTab === "requests" || activeTab === "gudang";
      const isSecondaryTab = [
        "produksi",
        "master",
        "menus",
        "inventaris",
      ].includes(activeTab);

      return [
        {
          id: "stok-bahan",
          label: "Kelola Rak",
          icon: Boxes,
          isActive: !isMoreOpen && activeTab === "stok-bahan",
          onClick: () => onTabChange("stok-bahan"),
        },
        {
          id: "opname-etalase",
          label: "Etalase",
          icon: ClipboardCheck,
          isActive: !isMoreOpen && activeTab === "opname-etalase",
          onClick: () => onTabChange("opname-etalase"),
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
          id: "requests",
          label: "Pengadaan",
          icon: ShoppingBag,
          isActive: !isMoreOpen && isProcurementSub,
          onClick: () => onTabChange("requests"),
        },
        {
          id: "more-menu",
          label: "Lainnya",
          icon: LayoutGrid,
          isActive: isMoreOpen || isSecondaryTab,
          onClick: () => onOpenMoreMenu?.(),
        },
      ];
    }

    // 3. Bagian Gudang (Terima PO, Rak & Aset Fisik) -> Beranda: /gudang
    if (role === "warehouse") {
      const isSecondaryTab = [
        "produksi",
        "opname-etalase",
        "master",
      ].includes(activeTab);

      return [
        {
          id: "gudang",
          label: "Terima PO",
          icon: PackageCheck,
          isActive: !isMoreOpen && activeTab === "gudang",
          onClick: () => onTabChange("gudang"),
        },
        {
          id: "stok-bahan",
          label: "Rak & Stok",
          icon: Boxes,
          isActive: !isMoreOpen && activeTab === "stok-bahan",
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
          id: "inventaris",
          label: "Aset",
          icon: Wrench,
          isActive: !isMoreOpen && activeTab === "inventaris",
          onClick: () => onTabChange("inventaris"),
        },
        {
          id: "more-menu",
          label: "Lainnya",
          icon: LayoutGrid,
          isActive: isMoreOpen || isSecondaryTab,
          onClick: () => onOpenMoreMenu?.(),
        },
      ];
    }

    // 4. Purchasing (Eksekusi PO, Vendor & Alert Stok) -> Beranda: /purchasing
    if (role === "purchasing") {
      const isSecondaryTab = [
        "requests",
        "transactions",
        "master",
        "menus",
      ].includes(activeTab);

      return [
        {
          id: "purchasing",
          label: "Order PO",
          icon: ShoppingBasket,
          isActive: !isMoreOpen && activeTab === "purchasing",
          badgeCount: purchasingReadyCount,
          onClick: () => onTabChange("purchasing"),
        },
        {
          id: "suppliers",
          label: "Vendor",
          icon: Store,
          isActive:
            !isMoreOpen &&
            (activeTab === "suppliers" || activeTab === "supplier-detail"),
          onClick: () => onTabChange("suppliers"),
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
          id: "stok-bahan",
          label: "Stok Alert",
          icon: Boxes,
          isActive: !isMoreOpen && activeTab === "stok-bahan",
          onClick: () => onTabChange("stok-bahan"),
        },
        {
          id: "more-menu",
          label: "Lainnya",
          icon: LayoutGrid,
          isActive: isMoreOpen || isSecondaryTab,
          onClick: () => onOpenMoreMenu?.(),
        },
      ];
    }

    // 5. Admin Akuntan / Input Transaksi -> Beranda: /transactions
    if (role === "admin_input") {
      const isCashOutSubTab = [
        "transactions",
        "talangan",
        "tukar-cash-ongkir",
        "bank-transfers",
        "transaksi-lanjutan",
      ].includes(activeTab);
      const isSecondaryTab = ["menus", "inventaris"].includes(activeTab);

      return [
        {
          id: "transactions",
          label: "Transaksi",
          icon: ReceiptText,
          isActive: !isMoreOpen && isCashOutSubTab,
          badgeCount: reimbursePendingCount,
          onClick: () => onTabChange("transactions"),
        },
        {
          id: "incoming",
          label: "Kas Masuk",
          icon: Wallet,
          isActive: !isMoreOpen && activeTab === "incoming",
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
          isActive: !isMoreOpen && activeTab === "requests",
          onClick: () => onTabChange("requests"),
        },
        {
          id: "more-menu",
          label: "Lainnya",
          icon: LayoutGrid,
          isActive: isMoreOpen || isSecondaryTab,
          onClick: () => onOpenMoreMenu?.(),
        },
      ];
    }

    // 6. Akuntan (Jurnal, Laporan SAK EMKM, Tempo & Talangan) -> Beranda: /accounting
    if (role === "accountant") {
      const isCashSubTab = [
        "transactions",
        "incoming",
        "tukar-cash-ongkir",
        "bank-transfers",
        "transaksi-lanjutan",
      ].includes(activeTab);
      const isSecondaryTab = [
        "laporan-umum",
        "suppliers",
        "supplier-detail",
        "master",
        "menus",
        "inventaris",
      ].includes(activeTab);

      return [
        {
          id: "accounting",
          label: "Akuntansi",
          icon: Scale,
          isActive: !isMoreOpen && activeTab === "accounting",
          onClick: () => onTabChange("accounting"),
        },
        {
          id: "transactions",
          label: "Transaksi",
          icon: ReceiptText,
          isActive: !isMoreOpen && isCashSubTab,
          onClick: () => onTabChange("transactions"),
        },
        {
          id: "unpaid",
          label: "Tempo",
          icon: CalendarClock,
          isActive: !isMoreOpen && activeTab === "unpaid",
          badgeCount: unpaidCount,
          onClick: () => onTabChange("unpaid"),
        },
        {
          id: "talangan",
          label: "Talangan",
          icon: HandCoins,
          isActive: !isMoreOpen && activeTab === "talangan",
          badgeCount: reimbursePendingCount,
          onClick: () => onTabChange("talangan"),
        },
        {
          id: "more-menu",
          label: "Lainnya",
          icon: LayoutGrid,
          isActive: isMoreOpen || isSecondaryTab,
          onClick: () => onOpenMoreMenu?.(),
        },
      ];
    }

    // 7. Owner / Admin Utama -> Beranda: / (overview)
    const isCashTab = [
      "transactions",
      "incoming",
      "unpaid",
      "talangan",
      "tukar-cash-ongkir",
      "bank-transfers",
      "transaksi-lanjutan",
    ].includes(activeTab);
    const isProcurementTab = [
      "approval",
      "requests",
      "purchasing",
      "gudang",
    ].includes(activeTab);
    const isSecondaryOwnerTab =
      activeTab !== "overview" && !isCashTab && !isProcurementTab;

    return [
      {
        id: "overview",
        label: "Ringkas",
        icon: LayoutDashboard,
        isActive: !isMoreOpen && activeTab === "overview",
        onClick: () => onTabChange("overview"),
      },
      {
        id: "transactions",
        label: "Transaksi",
        icon: ReceiptText,
        isActive: !isMoreOpen && isCashTab,
        badgeCount: unpaidCount + reimbursePendingCount,
        onClick: () => onTabChange("transactions"),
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
        id: "approval",
        label: "Approval",
        icon: ShieldCheck,
        isActive: !isMoreOpen && isProcurementTab,
        badgeCount: pendingApprovalCount + purchasingReadyCount,
        onClick: () => onTabChange("approval"),
      },
      {
        id: "more-menu",
        label: "Lainnya",
        icon: LayoutGrid,
        isActive: isMoreOpen || isSecondaryOwnerTab,
        onClick: () => onOpenMoreMenu?.(),
      },
    ];
  })();

  return (
    <nav
      aria-label="Navigasi cepat mobile"
      className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]/95 backdrop-blur-md"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <div className="grid grid-cols-5 items-stretch h-16 px-1 gap-0.5">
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
                  <Icon className="w-4 h-4" strokeWidth={2.3} />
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
                "ledger-press relative flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                item.isActive
                  ? "text-[var(--brand-accent-ink)] font-bold"
                  : "text-[var(--ledger-muted)] font-medium"
              )}
            >
              {item.isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 inset-x-3.5 h-[2.5px] rounded-b-full bg-[var(--brand-accent-ink)]"
                />
              )}
              <span className="relative inline-flex items-center justify-center">
                <Icon
                  className="w-[18px] h-[18px] shrink-0"
                  strokeWidth={item.isActive ? 2.2 : 1.8}
                />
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
