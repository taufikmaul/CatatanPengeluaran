import React from "react";
import {
  Upload,
  LogOut,
  Moon,
  Sun,
  ChevronUp,
  Wallet,
  Home,
  ShieldAlert,
  PackageCheck,
  ShoppingBag,
  Scale,
  MessageSquareText,
  ListChecks,
  ChefHat,
  ClipboardCheck,
  Boxes,
  X,
  Fingerprint,
  QrCode,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { getHubUrl } from "@/lib/hub";
import { Progress } from "@/components/ui/progress";
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarFooter,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { BrandMark } from "@/components/common/BrandLogo";
import { TelegramIcon } from "@/components/ui/TelegramIcon";
import { formatRupiah } from "@/lib/formatters";
import { getRolePortalMeta } from "@/lib/roleAccess";
import { cn } from "@/lib/utils";

export type DashboardTab =
  | "overview"
  | "transactions"
  | "incoming"
  | "accounting"
  | "laporan-umum"
  | "master"
  | "steward"
  | "menus"
  | "suppliers"
  | "supplier-detail"
  | "inventaris"
  | "tukar-cash-ongkir"
  | "bank-transfers"
  | "transaksi-lanjutan"
  | "talangan"
  | "unpaid"
  | "requests"
  | "approval"
  | "purchasing"
  | "gudang"
  | "produksi"
  | "opname-etalase"
  | "stok-bahan"
  | "users"
  | "config"
  | "ai-chat";

export type SelectableDashboardTab = Exclude<DashboardTab, "supplier-detail">;

export interface DashboardSidebarProps {
  activeTab: DashboardTab;
  onTabChange: (tab: SelectableDashboardTab) => void;
  onOpenImport: () => void;
  onOpenAuditDuplicates?: () => void;
  onOpenDataHygiene?: () => void;
  userRole?: string | null;
  canManageConfig?: boolean;
  monthlyBudgetLimit?: number | null;
  budgetUsedPct?: number | null;
  totalPengeluaran?: number;
  expenseCount?: number;
  unpaidCount?: number;
  reimbursePendingCount?: number;
  pendingApprovalCount?: number;
  purchasingReadyCount?: number;
  username?: string;
  staffId?: number | null;
  telegramConnected?: boolean;
  telegramUsername?: string | null;
  onOpenTelegramConnect?: () => void;
  onOpenPasskeyManager?: () => void;
  onOpenQrScanner?: () => void;
  onLogout: () => void;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
}

interface SidebarNavItemConfig {
  id: string;
  label: string;
  subtitle: string;
  icon: LucideIcon;
  isActive?: boolean;
  badgeCount?: number;
  badgeTone?: "rose" | "amber";
  size?: "default" | "sm";
  onClick: () => void;
}

function SidebarTooltipBody({
  title,
  subtitle,
  badgeCount = 0,
  badgeTone = "rose",
}: {
  title: string;
  subtitle: string;
  badgeCount?: number;
  badgeTone?: "rose" | "amber";
}) {
  const pillClass =
    badgeTone === "amber"
      ? "bg-[#9A5A0A] text-white dark:bg-[#F2B45A] dark:text-[#181C24]"
      : "bg-[#B4232C] text-white dark:bg-[#F27B82] dark:text-[#181C24]";

  return (
    <div className="flex max-w-[220px] flex-col gap-0.5 py-0.5">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-popover-foreground">
          {title}
        </span>
        {badgeCount > 0 && (
          <span
            className={cn(
              "inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold tabular-nums",
              pillClass
            )}
          >
            {badgeCount > 99 ? "99+" : badgeCount}
          </span>
        )}
      </div>
      <span className="text-[11px] leading-snug text-muted-foreground">
        {subtitle}
      </span>
    </div>
  );
}

function SidebarNavItem({ item }: { item: SidebarNavItemConfig }) {
  const Icon = item.icon;
  const badgeCount = item.badgeCount ?? 0;
  const formattedCount = badgeCount > 99 ? "99+" : String(badgeCount);

  const expandedBadgeClass =
    item.badgeTone === "amber"
      ? "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border border-[var(--signal-dp-border)]"
      : "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border border-[var(--signal-unpaid-border)]";

  const collapsedBadgeClass =
    item.badgeTone === "amber"
      ? "bg-[#9A5A0A] text-white dark:bg-[#F2B45A] dark:text-[#181C24]"
      : "bg-[#B4232C] text-white dark:bg-[#F27B82] dark:text-[#181C24]";

  return (
    <SidebarMenuItem>
      {/* Left spine indicator marks the active route in both expanded and collapsed rails */}
      {item.isActive && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -left-3 top-1/2 z-10 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--brand-accent-ink)]"
        />
      )}

      <SidebarMenuButton
        size={item.size ?? "default"}
        isActive={Boolean(item.isActive)}
        onClick={item.onClick}
        aria-label={
          badgeCount > 0 ? `${item.label} (${badgeCount} perlu perhatian)` : item.label
        }
        tooltip={{
          children: (
            <SidebarTooltipBody
              title={item.label}
              subtitle={item.subtitle}
              badgeCount={badgeCount}
              badgeTone={item.badgeTone}
            />
          ),
        }}
        className={cn(
          "border max-md:h-11",
          item.size === "sm" ? "text-[13px]" : "text-[13.5px]",
          item.isActive
            ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-soft-ink)] shadow-[0_1px_2px_rgba(15,107,78,0.06)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand-soft-ink)]"
            : "border-transparent font-medium text-[var(--ledger-muted)] hover:bg-[var(--ledger-recessed)] hover:text-[var(--ledger-ink)]"
        )}
      >
        <Icon
          strokeWidth={item.isActive ? 2.1 : 1.8}
          className={cn(
            "transition-colors duration-150",
            item.isActive
              ? "text-[var(--brand-accent-ink)]"
              : "text-[var(--ledger-muted)] group-hover/menu-item:text-[var(--ledger-ink)]"
          )}
        />
        <span className="flex-1 truncate group-data-[collapsible=icon]:hidden">
          {item.label}
        </span>
        {badgeCount > 0 && (
          <span
            className={cn(
              "ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums leading-none group-data-[collapsible=icon]:hidden",
              expandedBadgeClass
            )}
          >
            {formattedCount}
          </span>
        )}
      </SidebarMenuButton>

      {/* Preserves pending counts when collapsed without overflowing the 40x40 tile */}
      {badgeCount > 0 && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute -right-0.5 -top-1 z-20 hidden h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums leading-none ring-2 ring-[var(--ledger-surface)] group-data-[collapsible=icon]:flex",
            collapsedBadgeClass
          )}
        >
          {formattedCount}
        </span>
      )}
    </SidebarMenuItem>
  );
}

export function DashboardSidebar({
  activeTab,
  onTabChange,
  onOpenImport,
  onOpenAuditDuplicates,
  onOpenDataHygiene,
  userRole,
  canManageConfig = false,
  monthlyBudgetLimit,
  budgetUsedPct = 0,
  totalPengeluaran = 0,
  unpaidCount = 0,
  reimbursePendingCount = 0,
  pendingApprovalCount = 0,
  purchasingReadyCount = 0,
  username,
  staffId,
  telegramConnected = true,
  telegramUsername,
  onOpenTelegramConnect,
  onOpenPasskeyManager,
  onOpenQrScanner,
  onLogout,
  isDarkMode,
  onToggleDarkMode,
}: DashboardSidebarProps) {
  const { setOpenMobile, isMobile, state } = useSidebar();
  const isCollapsedDesktop = state === "collapsed" && !isMobile;

  const handleSelectTab = (tab: SelectableDashboardTab) => {
    onTabChange(tab);
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  const handleOpenImport = () => {
    onOpenImport();
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  const roleLabel =
    userRole === "staff"
      ? "Staff Biasa"
      : userRole === "manager"
      ? "Staff Manager"
      : userRole === "purchasing"
      ? "Purchasing"
      : userRole === "warehouse"
      ? "Gudang"
      : userRole === "admin_input"
      ? "Admin Akuntan"
      : userRole === "accountant"
      ? "Akuntan"
      : "Owner / Admin Utama";

  const isStaff = userRole === "staff";
  const isManager = userRole === "manager";
  const isWarehouse = userRole === "warehouse";
  const isPurchasing = userRole === "purchasing";
  const isAdminInput = userRole === "admin_input";
  const isAccountant = userRole === "accountant";
  const isOwner = !userRole || userRole === "admin";

  const homeTab: SelectableDashboardTab =
    isStaff || isManager
      ? "stok-bahan"
      : isWarehouse
      ? "gudang"
      : isPurchasing
      ? "purchasing"
      : isAccountant
      ? "accounting"
      : isAdminInput
      ? "transactions"
      : "overview";

  const userInitials = (username || roleLabel || "CK")
    .slice(0, 2)
    .toUpperCase();

  const budgetLimitNumber = monthlyBudgetLimit || 0;
  const safeBudgetPct = Math.min(Math.max(budgetUsedPct || 0, 0), 100);

  const isCashflowActive = [
    "overview",
    "transactions",
    "incoming",
    "unpaid",
    "talangan",
    "tukar-cash-ongkir",
    "bank-transfers",
    "transaksi-lanjutan",
  ].includes(activeTab);

  const isProcurementActive = [
    "requests",
    "approval",
    "purchasing",
    "gudang",
  ].includes(activeTab);

  const isCatalogActive = [
    "master",
    "steward",
    "menus",
    "suppliers",
    "supplier-detail",
    "inventaris",
  ].includes(activeTab);

  const isGovernanceActive = ["accounting", "laporan-umum", "config"].includes(activeTab);

  const totalCashflowBadge = (unpaidCount || 0) + (reimbursePendingCount || 0);
  const totalProcurementBadge =
    (pendingApprovalCount || 0) + (purchasingReadyCount || 0);

  const operationalItems: SidebarNavItemConfig[] = [];

  if (isOwner || isAccountant || isAdminInput || isPurchasing) {
    operationalItems.push({
      id: "cashflow",
      label: "Kas & Pengeluaran",
      subtitle:
        isAdminInput
          ? "Input & Daftar Transaksi Harian"
          : "Ringkasan, Transaksi, Tempo, Talangan, Arus Kas",
      icon: Wallet,
      isActive: isCashflowActive,
      badgeCount: totalCashflowBadge,
      badgeTone: "rose",
      onClick: () =>
        handleSelectTab(
          isCashflowActive
            ? (activeTab as SelectableDashboardTab)
            : isOwner
            ? "overview"
            : "transactions"
        ),
    });
  }

  if (isOwner || isManager || isStaff || isWarehouse || isPurchasing || isAdminInput) {
    operationalItems.push({
      id: "procurement",
      label: "Alur Pengadaan",
      subtitle: "Pengajuan Belanja, Approval Owner, PO, Penerimaan",
      icon: ShoppingBag,
      isActive: isProcurementActive,
      badgeCount: totalProcurementBadge,
      badgeTone: "amber",
      onClick: () =>
        handleSelectTab(
          isProcurementActive
            ? (activeTab as SelectableDashboardTab)
            : isOwner
            ? "approval"
            : isPurchasing
            ? "purchasing"
            : isWarehouse
            ? "gudang"
            : "requests"
        ),
    });
  }

  if (isOwner || isManager || isStaff || isWarehouse) {
    operationalItems.push(
      {
        id: "produksi",
        label: "Catatan Produksi",
        subtitle: "Input Dapur, Waste, & Stock Prepared",
        icon: ChefHat,
        isActive: activeTab === "produksi",
        onClick: () => handleSelectTab("produksi"),
      },
      {
        id: "opname-etalase",
        label: "Opname Etalase",
        subtitle: "Closing Fisik Harian, Retur, & Selisih",
        icon: ClipboardCheck,
        isActive: activeTab === "opname-etalase",
        onClick: () => handleSelectTab("opname-etalase"),
      }
    );
  }

  if (isOwner || isManager || isStaff || isWarehouse || isPurchasing) {
    operationalItems.push({
      id: "stok-bahan",
      label: "Rak & Stok Bahan",
      subtitle: "QR Rak / Display, Saldo Bahan, Lot FEFO, & Alert",
      icon: Boxes,
      isActive: activeTab === "stok-bahan",
      onClick: () => handleSelectTab("stok-bahan"),
    });
  }

  if (onOpenQrScanner && (isOwner || isManager || isStaff || isWarehouse)) {
    operationalItems.push({
      id: "scan-qr-rak",
      label: "Scan QR Rak",
      subtitle: "Buka kamera HP untuk scan stiker rak",
      icon: QrCode,
      onClick: () => {
        onOpenQrScanner();
        if (isMobile) setOpenMobile(false);
      },
    });
  }

  const businessItems: SidebarNavItemConfig[] = [];
  if (isOwner || isManager || isPurchasing || isWarehouse || isAdminInput || isAccountant || isStaff) {
    businessItems.push({
      id: "catalog",
      label: "Katalog & Aset",
      subtitle: "Item Bahan, Menu HPP, Supplier, Inventaris Aset",
      icon: PackageCheck,
      isActive: isCatalogActive,
      onClick: () =>
        handleSelectTab(
          isCatalogActive
            ? (activeTab as SelectableDashboardTab)
            : isAccountant
            ? "suppliers"
            : isWarehouse
            ? "inventaris"
            : "master"
        ),
    });

    if (isOwner || isAccountant || canManageConfig) {
      businessItems.push({
        id: "governance",
        label: "Laporan & Kontrol",
        subtitle:
          isAccountant
            ? "Akuntansi SAK EMKM & Laporan Umum"
            : "Akuntansi SAK EMKM, Laporan Umum, Pengaturan",
        icon: Scale,
        isActive: isGovernanceActive,
        onClick: () =>
          handleSelectTab(
            isGovernanceActive
              ? (activeTab as SelectableDashboardTab)
              : isOwner || isAccountant
              ? "accounting"
              : "config"
          ),
      });
    }

    if (isOwner || canManageConfig) {
      businessItems.push({
        id: "users",
        label: "User & Akses",
        subtitle: "Akun Staf, Role RBAC, Passkey & Telegram",
        icon: Users,
        isActive: activeTab === "users",
        onClick: () => handleSelectTab("users"),
      });
    }

    if (userRole === "admin") {
      businessItems.push({
        id: "ai-chat",
        label: "Asisten AI",
        subtitle: "Tanya data keuangan dan transaksi lewat chat",
        icon: MessageSquareText,
        isActive: activeTab === "ai-chat",
        onClick: () => handleSelectTab("ai-chat"),
      });
    }
  }

  const utilityItems: SidebarNavItemConfig[] = [];
  if (isOwner) {
    utilityItems.push({
      id: "import-csv",
      label: "Import CSV",
      subtitle: "Unggah mutasi atau daftar belanja massal",
      icon: Upload,
      size: "sm",
      onClick: handleOpenImport,
    });

    if (onOpenDataHygiene) {
      utilityItems.push({
        id: "data-hygiene",
        label: "Rapikan Data",
        subtitle: "Cek kesehatan dan standarisasi satuan transaksi",
        icon: ListChecks,
        size: "sm",
        onClick: () => {
          onOpenDataHygiene();
          if (isMobile) setOpenMobile(false);
        },
      });
    }

    if (onOpenAuditDuplicates) {
      utilityItems.push({
        id: "audit-duplicates",
        label: "Audit Duplikat",
        subtitle: "Deteksi entri ganda berdasarkan nama, tanggal, nominal",
        icon: ShieldAlert,
        size: "sm",
        onClick: () => {
          onOpenAuditDuplicates();
          if (isMobile) setOpenMobile(false);
        },
      });
    }
  }

  return (
    <Sidebar
      collapsible="icon"
      className="border-r border-[var(--ledger-hairline)]"
    >
      {/* Brand Header: exact h-16 (64px) height aligns hairline flush with DashboardHeader */}
      <SidebarHeader className="h-16 shrink-0 flex-row items-center justify-between gap-2 overflow-hidden border-b border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] px-3 py-0">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => handleSelectTab(homeTab)}
              aria-label="Catatan Kerja, kembali ke beranda"
              className="group/brand ledger-press flex min-w-0 flex-1 items-center rounded-[10px] p-0 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--ledger-surface)] group-data-[collapsible=icon]:w-10 group-data-[collapsible=icon]:flex-none"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] transition-transform duration-150 group-hover/brand:scale-[1.03]">
                <BrandMark size={38} />
              </div>
              <div className="ml-2.5 flex min-w-0 flex-1 flex-col overflow-hidden whitespace-nowrap transition-[opacity,margin] duration-150 group-data-[collapsible=icon]:hidden">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-sm font-extrabold tracking-tight text-[var(--ledger-ink)]">
                    Historycake
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] font-mono text-[10px] text-[var(--ledger-muted)] shrink-0">
                    {userRole || "admin"}
                  </span>
                </div>
                <span className="truncate text-[11px] font-medium text-[var(--ledger-muted)]">
                  Portal {getRolePortalMeta(userRole).badge}
                </span>
              </div>
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="right"
            align="center"
            sideOffset={16}
            hidden={!isCollapsedDesktop}
          >
            <SidebarTooltipBody
              title="Catatan Kerja"
              subtitle="Operasional & Pembukuan"
            />
          </TooltipContent>
        </Tooltip>

        {isMobile && (
          <button
            type="button"
            onClick={() => setOpenMobile(false)}
            aria-label="Tutup menu navigasi"
            className="ledger-press flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--ledger-hairline)] text-[var(--ledger-muted)] hover:bg-[var(--ledger-recessed)] hover:text-[var(--ledger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </SidebarHeader>

      {/* Main Navigation */}
      <SidebarContent className="gap-0 bg-[var(--ledger-surface)] px-3 py-3">
        {/* Group 1: Operasional & Keuangan */}
        <SidebarGroup>
          <SidebarGroupLabel className="mb-1">Operasional</SidebarGroupLabel>
          <SidebarMenu className="gap-1.5">
            {operationalItems.map((item) => (
              <SidebarNavItem key={item.id} item={item} />
            ))}
          </SidebarMenu>
        </SidebarGroup>

        {/* Group 2: Bisnis & Kontrol */}
        {businessItems.length > 0 && (
          <>
            <SidebarSeparator className="mx-auto my-2.5 hidden h-[1px] w-6 bg-[var(--ledger-hairline)] group-data-[collapsible=icon]:block" />
            <SidebarGroup className="mt-5 group-data-[collapsible=icon]:mt-0">
              <SidebarGroupLabel className="mb-1">
                Bisnis &amp; Kontrol
              </SidebarGroupLabel>
              <SidebarMenu className="gap-1.5">
                {businessItems.map((item) => (
                  <SidebarNavItem key={item.id} item={item} />
                ))}
              </SidebarMenu>
            </SidebarGroup>
          </>
        )}

        {/* Group 3: Utilitas Data & Import */}
        {utilityItems.length > 0 && (
          <>
            <SidebarSeparator className="mx-auto my-2.5 hidden h-[1px] w-6 bg-[var(--ledger-hairline)] group-data-[collapsible=icon]:block" />
            <SidebarGroup className="mt-5 group-data-[collapsible=icon]:mt-0">
              <SidebarGroupLabel className="mb-1">Utilitas</SidebarGroupLabel>
              <SidebarMenu className="gap-1 group-data-[collapsible=icon]:gap-1.5">
                {utilityItems.map((item) => (
                  <SidebarNavItem key={item.id} item={item} />
                ))}
              </SidebarMenu>
            </SidebarGroup>
          </>
        )}
      </SidebarContent>

      {/* Sidebar Footer */}
      <SidebarFooter className="shrink-0 gap-0 border-t border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3">
        {/* Real Budget Widget (when configured, expanded only) */}
        {budgetLimitNumber > 0 && (
          <div className="mb-3 space-y-2 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-recessed)] p-3 group-data-[collapsible=icon]:hidden">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--ledger-ink)]">
                <Wallet className="h-3.5 w-3.5 text-[var(--brand-accent-ink)]" />
                <span>Anggaran Bulan Ini</span>
              </div>
              <span className="font-bold tabular-nums text-[var(--ledger-ink)]">
                {safeBudgetPct.toFixed(0)}%
              </span>
            </div>
            <Progress value={safeBudgetPct} className="h-1.5" />
            <div className="flex items-center justify-between text-[11px] font-medium tabular-nums text-[var(--ledger-muted)]">
              <span>{formatRupiah(totalPengeluaran)}</span>
              <span>Batas {formatRupiah(budgetLimitNumber)}</span>
            </div>
          </div>
        )}

        {/* User Account / Profile Menu */}
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton
                  size="lg"
                  className="border border-transparent hover:bg-[var(--ledger-recessed)] data-[state=open]:border-[var(--ledger-hairline)] data-[state=open]:bg-[var(--ledger-recessed)] max-md:h-12"
                  tooltip={{
                    children: (
                      <SidebarTooltipBody
                        title={
                          username ||
                          (userRole === "admin_input" ? "Admin Input" : "Owner")
                        }
                        subtitle={`${roleLabel} · Menu akun & tema`}
                      />
                    ),
                  }}
                >
                  <Avatar className="h-8 w-8 shrink-0 rounded-lg border border-[var(--brand-soft-border)]">
                    <AvatarFallback className="rounded-lg bg-[var(--brand-soft)] text-xs font-bold text-[var(--brand-soft-ink)]">
                      {userInitials}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid min-w-0 flex-1 text-left text-xs leading-tight group-data-[collapsible=icon]:hidden">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate font-semibold text-[var(--ledger-ink)]">
                        {username ||
                          (userRole === "admin_input" ? "Admin Input" : "Owner")}
                      </span>
                      {staffId ? (
                        <span
                          className={`text-[10px] font-bold shrink-0 ${
                            telegramConnected ? "text-[var(--signal-cleared)]" : "text-[var(--signal-unpaid)]"
                          }`}
                        >
                          {telegramConnected ? "TG ✓" : "TG !"}
                        </span>
                      ) : null}
                    </div>
                    <span className="truncate text-[11px] text-[var(--ledger-muted)]">
                      {telegramUsername ? `@${telegramUsername} · ` : ""}{roleLabel}
                    </span>
                  </div>
                  <ChevronUp className="ml-auto h-4 w-4 text-[var(--ledger-muted)] group-data-[collapsible=icon]:hidden" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side={isCollapsedDesktop ? "right" : "top"}
                sideOffset={isCollapsedDesktop ? 16 : 8}
                align="end"
                className="w-56 rounded-xl border border-[var(--ledger-hairline)] bg-popover p-1.5 shadow-lg"
              >
                <DropdownMenuLabel className="px-2 py-1.5 text-xs">
                  <div className="font-semibold text-[var(--ledger-ink)]">
                    Akun Aktif
                  </div>
                  <div className="text-[11px] font-normal text-[var(--ledger-muted)]">
                    {roleLabel}
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {staffId && onOpenPasskeyManager && (
                  <>
                    <DropdownMenuItem
                      onClick={onOpenPasskeyManager}
                      className="cursor-pointer gap-2 rounded-lg text-xs"
                    >
                      <Fingerprint className="h-4 w-4 text-[var(--brand-accent-ink)]" />
                      <span>Kelola Sidik Jari / Passkey</span>
                    </DropdownMenuItem>
                    {onOpenTelegramConnect && (
                      <DropdownMenuItem
                        onClick={onOpenTelegramConnect}
                        className="cursor-pointer gap-2 rounded-lg text-xs"
                      >
                        <TelegramIcon className="h-4 w-4 text-sky-600" />
                        <span>
                          {telegramConnected
                            ? `Telegram: ${telegramUsername ? `@${telegramUsername}` : "Terhubung"}`
                            : "Hubungkan Bot Telegram (Wajib)"}
                        </span>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem
                  onClick={onToggleDarkMode}
                  className="cursor-pointer gap-2 rounded-lg text-xs"
                >
                  {isDarkMode ? (
                    <>
                      <Sun className="h-4 w-4 text-[var(--signal-dp)]" />
                      <span>Mode Terang</span>
                    </>
                  ) : (
                    <>
                      <Moon className="h-4 w-4 text-[var(--ledger-muted)]" />
                      <span>Mode Gelap</span>
                    </>
                  )}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <a
                    href={getHubUrl()}
                    className="flex cursor-pointer items-center gap-2 rounded-lg text-xs text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  >
                    <Home className="h-4 w-4 shrink-0 text-[var(--ledger-muted)]" />
                    <span>Kembali ke Portal Hub</span>
                  </a>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={onLogout}
                  className="cursor-pointer gap-2 rounded-lg text-xs text-[var(--signal-unpaid)] focus:bg-[var(--signal-unpaid-soft)] focus:text-[var(--signal-unpaid)]"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Keluar Akun</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
