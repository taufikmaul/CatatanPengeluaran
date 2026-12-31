import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Boxes,
  CalendarClock,
  ChefHat,
  ChevronDown,
  ClipboardCheck,
  Fingerprint,
  HandCoins,
  Home,
  Landmark,
  LayoutDashboard,
  ListChecks,
  LogOut,
  MessageSquareText,
  Moon,
  PackageCheck,
  Plus,
  QrCode,
  ReceiptText,
  Repeat2,
  Scale,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  ShoppingBasket,
  Sparkles,
  Store,
  Sun,
  Upload,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { BrandMark } from "@/components/common/BrandLogo";
import { cn } from "@/lib/utils";
import { getHubUrl } from "@/lib/hub";
import {
  type AppTab,
  canRoleAccessRackQr,
  isTabAllowedForRole,
} from "@/lib/roleAccess";
import type { DashboardTab, SelectableDashboardTab } from "./dashboard-sidebar";

export type MobileMenuGroupId =
  | "cashflow"
  | "procurement"
  | "operations"
  | "catalog"
  | "governance";

interface SubMenuItem {
  tab: SelectableDashboardTab;
  label: string;
  shortDesc: string;
  icon: LucideIcon;
  badgeCount?: number;
  badgeTone?: "rose" | "amber" | "purple";
}

interface SubMenuGroup {
  id: MobileMenuGroupId;
  title: string;
  icon: LucideIcon;
  items: SubMenuItem[];
  badgeTotal: number;
}

export interface MobileSubMenuSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeTab: DashboardTab;
  userRole?: string | null;
  canManageConfig?: boolean;
  username?: string | null;
  staffId?: number | null;
  telegramConnected?: boolean;
  telegramUsername?: string | null;
  unpaidCount?: number;
  reimbursePendingCount?: number;
  pendingApprovalCount?: number;
  purchasingReadyCount?: number;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  onTabChange: (tab: SelectableDashboardTab) => void;
  onOpenAddExpense?: () => void;
  onOpenQrScanner?: () => void;
  onOpenImport?: () => void;
  onOpenDataHygiene?: () => void;
  onOpenAuditDuplicates?: () => void;
  onOpenTelegramConnect?: () => void;
  onOpenPasskeyManager?: () => void;
  onLogout: () => void;
}

export function getActiveGroupForTab(tab: DashboardTab): MobileMenuGroupId {
  if (
    [
      "overview",
      "transactions",
      "incoming",
      "unpaid",
      "talangan",
      "tukar-cash-ongkir",
      "bank-transfers",
      "transaksi-lanjutan",
    ].includes(tab)
  ) {
    return "cashflow";
  }
  if (["requests", "approval", "purchasing", "gudang"].includes(tab)) {
    return "procurement";
  }
  if (["stok-bahan", "produksi", "opname-etalase"].includes(tab)) {
    return "operations";
  }
  if (
    ["master", "steward", "menus", "suppliers", "supplier-detail", "inventaris"].includes(
      tab
    )
  ) {
    return "catalog";
  }
  return "governance";
}

const ROLE_LABELS: Record<string, string> = {
  admin: "Owner",
  manager: "Staff Manager",
  accountant: "Akuntan",
  purchasing: "Purchasing",
  warehouse: "Gudang",
  staff: "Staf Produksi",
  admin_input: "Admin Akuntan",
};

export const MobileSubMenuSheet: React.FC<MobileSubMenuSheetProps> = ({
  open,
  onOpenChange,
  activeTab,
  userRole,
  canManageConfig = false,
  username,
  staffId,
  telegramConnected = false,
  telegramUsername,
  unpaidCount = 0,
  reimbursePendingCount = 0,
  pendingApprovalCount = 0,
  purchasingReadyCount = 0,
  isDarkMode,
  onToggleDarkMode,
  onTabChange,
  onOpenAddExpense,
  onOpenQrScanner,
  onOpenImport,
  onOpenDataHygiene,
  onOpenAuditDuplicates,
  onOpenTelegramConnect,
  onOpenPasskeyManager,
  onLogout,
}) => {
  const role = userRole || "admin";
  const isOwner = role === "admin";
  const canAddExpense =
    role === "admin" || role === "admin_input" || role === "purchasing";
  const canScanQr = canRoleAccessRackQr(role) && Boolean(onOpenQrScanner);
  const activeGroupId = getActiveGroupForTab(activeTab);

  const groups = useMemo<SubMenuGroup[]>(() => {
    const can = (tab: AppTab) => {
      if ((tab === "config" || tab === "users") && canManageConfig) return true;
      return isTabAllowedForRole(role, tab);
    };

    const rawGroups: Array<{
      id: MobileMenuGroupId;
      title: string;
      icon: LucideIcon;
      candidates: SubMenuItem[];
    }> = [
      {
        id: "cashflow",
        title: "Kas & Pembukuan",
        icon: Wallet,
        candidates: [
          {
            tab: "overview",
            label: "Ringkasan Kas",
            shortDesc: "KPI & arus kas utama",
            icon: LayoutDashboard,
          },
          {
            tab: "transactions",
            label: "Pengeluaran",
            shortDesc: "Catatan belanja harian",
            icon: ReceiptText,
          },
          {
            tab: "incoming",
            label: "Uang Masuk",
            shortDesc: "Penjualan POS & bank",
            icon: ArrowDownToLine,
          },
          {
            tab: "unpaid",
            label: "Belum Lunas",
            shortDesc: "Tagihan tempo & DP",
            icon: CalendarClock,
            badgeCount: unpaidCount,
            badgeTone: "rose",
          },
          {
            tab: "talangan",
            label: "Talangan Staf",
            shortDesc: "Reimburse karyawan",
            icon: HandCoins,
            badgeCount: reimbursePendingCount,
            badgeTone: "purple",
          },
          {
            tab: "bank-transfers",
            label: "Transfer Dana",
            shortDesc: "Mutasi antar rekening",
            icon: Repeat2,
          },
          {
            tab: "tukar-cash-ongkir",
            label: "Kurir & Kasir",
            shortDesc: "Tukar cash & ongkir",
            icon: ArrowLeftRight,
          },
          {
            tab: "transaksi-lanjutan",
            label: "Modal & Pinjaman",
            shortDesc: "Kasbon & non-rutin",
            icon: Landmark,
          },
        ],
      },
      {
        id: "procurement",
        title: "Pengadaan & Gudang",
        icon: ShoppingBag,
        candidates: [
          {
            tab: "requests",
            label: "Pengajuan Belanja",
            shortDesc: "Request bahan dapur/toko",
            icon: ShoppingBag,
          },
          {
            tab: "approval",
            label: "Approval Owner",
            shortDesc: "Persetujuan belanja",
            icon: ShieldCheck,
            badgeCount: pendingApprovalCount,
            badgeTone: "amber",
          },
          {
            tab: "purchasing",
            label: "Pemesanan (PO)",
            shortDesc: "Order ke supplier",
            icon: ShoppingBasket,
            badgeCount: purchasingReadyCount,
            badgeTone: "amber",
          },
          {
            tab: "gudang",
            label: "Terima Gudang",
            shortDesc: "Cek fisik & kedaluwarsa",
            icon: PackageCheck,
          },
        ],
      },
      {
        id: "operations",
        title: "Dapur, Rak & Opname",
        icon: Boxes,
        candidates: [
          {
            tab: "stok-bahan",
            label: "Rak & Stok Bahan",
            shortDesc: "Kartu stok QR & FEFO",
            icon: Boxes,
          },
          {
            tab: "produksi",
            label: "Catatan Produksi",
            shortDesc: "Baking, base cake, reject",
            icon: ChefHat,
          },
          {
            tab: "opname-etalase",
            label: "Opname Etalase",
            shortDesc: "Closing fisik harian",
            icon: ClipboardCheck,
          },
        ],
      },
      {
        id: "catalog",
        title: "Katalog & Aset",
        icon: PackageCheck,
        candidates: [
          {
            tab: "master",
            label: "Item & Satuan",
            shortDesc: "Standar bahan & konversi",
            icon: PackageCheck,
          },
          {
            tab: "menus",
            label: "Menu & Resep HPP",
            shortDesc: "Kalkulasi margin produk",
            icon: BookOpen,
          },
          {
            tab: "suppliers",
            label: "Supplier & Kurir",
            shortDesc: "Direktori vendor mitra",
            icon: Store,
          },
          {
            tab: "inventaris",
            label: "Inventaris Aset",
            shortDesc: "Label QR & penyusutan",
            icon: Boxes,
          },
          {
            tab: "steward",
            label: "AI Steward",
            shortDesc: "Kurasi katalog otomatis",
            icon: Sparkles,
          },
        ],
      },
      {
        id: "governance",
        title: "Laporan & Kontrol",
        icon: Scale,
        candidates: [
          {
            tab: "accounting",
            label: "Laporan Akuntansi",
            shortDesc: "SAK EMKM, Neraca, L/R",
            icon: Scale,
          },
          {
            tab: "laporan-umum",
            label: "Laporan Umum",
            shortDesc: "Rekap operasional bulanan",
            icon: BarChart3,
          },
          {
            tab: "ai-chat",
            label: "Asisten AI",
            shortDesc: "Tanya data keuangan",
            icon: MessageSquareText,
          },
          {
            tab: "users",
            label: "User & Hak Akses",
            shortDesc: "Akun staf, PIN & RBAC",
            icon: Users,
          },
          {
            tab: "config",
            label: "Pengaturan Sistem",
            shortDesc: "Rekening, kategori, limit",
            icon: Settings,
          },
        ],
      },
    ];

    const filtered = rawGroups
      .map((grp) => {
        const items = grp.candidates.filter((it) => can(it.tab));
        const badgeTotal = items.reduce((sum, it) => sum + (it.badgeCount || 0), 0);
        return {
          id: grp.id,
          title: grp.title,
          icon: grp.icon,
          items,
          badgeTotal,
        };
      })
      .filter((grp) => grp.items.length > 0);

    // Put active module group first so contextual sub-menus are right under the user's thumb
    return [...filtered].sort((a, b) => {
      if (a.id === activeGroupId) return -1;
      if (b.id === activeGroupId) return 1;
      return 0;
    });
  }, [
    role,
    canManageConfig,
    unpaidCount,
    reimbursePendingCount,
    pendingApprovalCount,
    purchasingReadyCount,
    activeGroupId,
  ]);

  const totalItemsCount = useMemo(
    () => groups.reduce((acc, g) => acc + g.items.length, 0),
    [groups]
  );

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) return;
    // Expand all groups automatically when total items <= 11; otherwise expand active group + groups with badges
    const next: Record<string, boolean> = {};
    for (const g of groups) {
      next[g.id] =
        totalItemsCount <= 11 || g.id === activeGroupId || g.badgeTotal > 0;
    }
    setExpandedGroups(next);
  }, [open, groups, activeGroupId, totalItemsCount]);

  const toggleGroup = (id: string) => {
    setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectRoute = (tab: SelectableDashboardTab) => {
    onTabChange(tab);
    onOpenChange(false);
  };

  const runAction = (fn?: () => void) => {
    onOpenChange(false);
    fn?.();
  };

  const roleDisplay = ROLE_LABELS[role] || "Pengguna";

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[88dvh]">
        <DrawerHeader className="px-4 pt-2 pb-2.5 border-b border-[color:var(--ledger-hairline)] flex-row items-center justify-between gap-3 text-left space-y-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size={30} />
            <div className="min-w-0">
              <DrawerTitle className="text-sm font-bold text-[var(--ledger-ink)] truncate">
                Sub-Menu &amp; Fitur
              </DrawerTitle>
              <DrawerDescription className="text-[11px] text-[var(--ledger-muted)] truncate">
                {username || roleDisplay} · {roleDisplay}
              </DrawerDescription>
            </div>
          </div>

          <DrawerClose
            aria-label="Tutup menu"
            className="ledger-press inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="w-4 h-4" />
          </DrawerClose>
        </DrawerHeader>

        <div className="sheet-scroll-contain px-3.5 py-3 space-y-3">
          {/* Quick Primary Tools Strip */}
          {(canAddExpense || canScanQr || isOwner) && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
              {canAddExpense && onOpenAddExpense && (
                <button
                  type="button"
                  onClick={() => runAction(onOpenAddExpense)}
                  className="ledger-press min-h-[44px] px-3.5 rounded-xl bg-[var(--brand-accent)] text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Catat Pengeluaran</span>
                </button>
              )}
              {canScanQr && (
                <button
                  type="button"
                  onClick={() => runAction(onOpenQrScanner)}
                  className="ledger-press min-h-[44px] px-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                >
                  <QrCode className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                  <span>Scan QR Rak</span>
                </button>
              )}
              {isOwner && onOpenDataHygiene && (
                <button
                  type="button"
                  onClick={() => runAction(onOpenDataHygiene)}
                  className="ledger-press min-h-[44px] px-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                >
                  <ListChecks className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                  <span>Rapikan Data</span>
                </button>
              )}
              {isOwner && onOpenAuditDuplicates && (
                <button
                  type="button"
                  onClick={() => runAction(onOpenAuditDuplicates)}
                  className="ledger-press min-h-[44px] px-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-[var(--signal-dp)]" />
                  <span>Audit Duplikat</span>
                </button>
              )}
              {isOwner && onOpenImport && (
                <button
                  type="button"
                  onClick={() => runAction(onOpenImport)}
                  className="ledger-press min-h-[44px] px-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                >
                  <Upload className="w-3.5 h-3.5 text-[var(--ledger-muted)]" />
                  <span>Import CSV</span>
                </button>
              )}
            </div>
          )}

          {/* Categorized Module Sub-Menus */}
          <div className="space-y-2.5">
            {groups.map((group) => {
              const GroupIcon = group.icon;
              const isCurrentGroup = group.id === activeGroupId;
              const isExpanded = Boolean(expandedGroups[group.id]);

              return (
                <section
                  key={group.id}
                  aria-label={group.title}
                  className={cn(
                    "rounded-xl border overflow-hidden",
                    isCurrentGroup
                      ? "border-[var(--brand-soft-border)] bg-[var(--ledger-canvas)]/60"
                      : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.id)}
                    aria-expanded={isExpanded}
                    className="w-full min-h-[44px] px-3 py-2 flex items-center justify-between gap-2 text-left ledger-hover-recessed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <GroupIcon
                        className={cn(
                          "w-4 h-4 shrink-0",
                          isCurrentGroup
                            ? "text-[var(--brand-accent-ink)]"
                            : "text-[var(--ledger-muted)]"
                        )}
                      />
                      <span className="text-xs font-bold text-[var(--ledger-ink)] truncate">
                        {group.title}
                      </span>
                      {isCurrentGroup && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] shrink-0">
                          Aktif
                        </span>
                      )}
                      {group.badgeTotal > 0 && (
                        <span className="text-[10px] font-bold tabular-nums px-1.5 py-0.5 rounded-full bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] shrink-0">
                          {group.badgeTotal}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10.5px] text-[var(--ledger-muted)] tabular-nums">
                        {group.items.length} menu
                      </span>
                      <ChevronDown
                        className={cn(
                          "w-4 h-4 text-[var(--ledger-muted)] transition-transform duration-150",
                          isExpanded && "rotate-180"
                        )}
                      />
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="grid grid-cols-2 gap-1.5 p-2 pt-1 border-t border-[color:var(--ledger-hairline)]">
                      {group.items.map((item) => {
                        const ItemIcon = item.icon;
                        const isItemActive =
                          activeTab === item.tab ||
                          (item.tab === "suppliers" && activeTab === "supplier-detail");
                        const badge = item.badgeCount || 0;

                        const badgeCls =
                          item.badgeTone === "amber"
                            ? "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)]"
                            : item.badgeTone === "purple"
                            ? "bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)] border-[var(--signal-talangan-border)]"
                            : "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[var(--signal-unpaid-border)]";

                        return (
                          <button
                            key={item.tab}
                            type="button"
                            onClick={() => selectRoute(item.tab)}
                            aria-current={isItemActive ? "page" : undefined}
                            className={cn(
                              "ledger-press min-h-[52px] px-2.5 py-2 rounded-lg border text-left flex items-start gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              isItemActive
                                ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                                : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] ledger-hover-recessed"
                            )}
                          >
                            <ItemIcon
                              className={cn(
                                "w-4 h-4 shrink-0 mt-0.5",
                                isItemActive
                                  ? "text-[var(--brand-accent-ink)]"
                                  : "text-[var(--ledger-muted)]"
                              )}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-xs font-semibold leading-tight truncate">
                                  {item.label}
                                </span>
                                {badge > 0 && (
                                  <span
                                    className={cn(
                                      "text-[10px] font-bold tabular-nums px-1.5 py-0.2 rounded-full border shrink-0",
                                      badgeCls
                                    )}
                                  >
                                    {badge > 99 ? "99+" : badge}
                                  </span>
                                )}
                              </div>
                              <span
                                className={cn(
                                  "block text-[10.5px] leading-snug truncate mt-0.5",
                                  isItemActive
                                    ? "text-[var(--brand-soft-ink)]/80"
                                    : "text-[var(--ledger-muted)]"
                                )}
                              >
                                {item.shortDesc}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          {/* Preferences & Account Strip */}
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)]/70 p-2 space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onToggleDarkMode}
                className="ledger-press min-h-[44px] px-3 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {isDarkMode ? (
                  <>
                    <Sun className="w-4 h-4 text-[var(--signal-dp)] shrink-0" />
                    <span className="truncate">Mode Terang</span>
                  </>
                ) : (
                  <>
                    <Moon className="w-4 h-4 text-[var(--ledger-muted)] shrink-0" />
                    <span className="truncate">Mode Gelap</span>
                  </>
                )}
              </button>

              <a
                href={getHubUrl()}
                className="ledger-press min-h-[44px] px-3 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Home className="w-4 h-4 text-[var(--ledger-muted)] shrink-0" />
                <span className="truncate">Portal Hub</span>
              </a>

              {staffId && onOpenTelegramConnect && (
                <button
                  type="button"
                  onClick={() => runAction(onOpenTelegramConnect)}
                  className="ledger-press min-h-[44px] px-3 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Send className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                  <span className="truncate">
                    {telegramConnected
                      ? telegramUsername
                        ? `@${telegramUsername}`
                        : "Telegram Aktif"
                      : "Tautkan Telegram"}
                  </span>
                </button>
              )}

              {onOpenPasskeyManager && (
                <button
                  type="button"
                  onClick={() => runAction(onOpenPasskeyManager)}
                  className="ledger-press min-h-[44px] px-3 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Fingerprint className="w-4 h-4 text-[var(--brand-accent-ink)] shrink-0" />
                  <span className="truncate">Passkey / Sidik Jari</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => runAction(onLogout)}
              className="ledger-press w-full min-h-[44px] px-3 rounded-lg border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-xs font-semibold text-[var(--signal-unpaid)] flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span>Keluar Akun</span>
            </button>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
};
