import React, { useEffect, useState } from "react";
import {
  Bell,
  Calendar,
  ChevronDown,
  LogOut,
  Moon,
  Plus,
  Sun,
  AlertTriangle,
  Receipt,
  CheckCircle2,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Crown,
  ShoppingBasket,
  PackageCheck,
  ChefHat,
  PenTool,
  Briefcase,
  Scale,
  Fingerprint,
  Send,
  LayoutGrid,
} from "lucide-react";
import { BrandMark } from "@/components/common/BrandLogo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { formatRupiah, formatRupiahCompact } from "@/lib/formatters";
import { getRolePortalMeta } from "@/lib/roleAccess";
import { BackgroundQueuePopover } from "@/components/common/BackgroundQueuePopover";

export interface DashboardHeaderProps {
  activeTab: "overview" | "transactions" | "incoming" | "accounting" | "laporan-umum" | "master" | "steward" | "menus" | "suppliers" | "supplier-detail" | "inventaris" | "tukar-cash-ongkir" | "bank-transfers" | "transaksi-lanjutan" | "talangan" | "unpaid" | "requests" | "approval" | "purchasing" | "gudang" | "produksi" | "opname-etalase" | "stok-bahan" | "users" | "config" | "ai-chat";
  month: number;
  monthEnd?: number;
  year: number;
  onMonthChange: (month: number, monthEnd?: number) => void;
  onPeriodChange?: (monthStart: number, monthEnd: number, year: number) => void;
  onYearChange: (year: number) => void;
  onOpenAddExpense: () => void;
  userRole?: string | null;
  username?: string | null;
  staffId?: number | null;
  telegramConnected?: boolean;
  onOpenTelegramConnect?: () => void;
  onOpenPasskeyManager?: () => void;
  unpaidCount?: number;
  unpaidTotal?: number;
  reimburseCount?: number;
  onFilterUnpaid?: () => void;
  onFilterReimburse?: () => void;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  onOpenMobileSubMenu?: () => void;
  onLogout?: () => void;
}

const MONTH_NAMES = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

export function DashboardHeader({
  activeTab,
  month,
  monthEnd,
  year,
  onMonthChange,
  onPeriodChange,
  onYearChange,
  onOpenAddExpense,
  userRole,
  username,
  staffId,
  telegramConnected = false,
  onOpenTelegramConnect,
  onOpenPasskeyManager,
  unpaidCount = 0,
  unpaidTotal = 0,
  reimburseCount = 0,
  onFilterUnpaid,
  onFilterReimburse,
  isDarkMode,
  onToggleDarkMode,
  onOpenMobileSubMenu,
  onLogout,
}: DashboardHeaderProps) {
  const [isAlertsOpen, setIsAlertsOpen] = useState(false);
  const [isPeriodOpen, setIsPeriodOpen] = useState(false);
  const [rangeAnchor, setRangeAnchor] = useState<number | null>(null);
  const { state: sidebarState, isMobile } = useSidebar();
  const isSidebarExpanded = sidebarState === "expanded";

  const effectiveMonthEnd = monthEnd || month;
  const now = new Date();
  const currentRealMonth = now.getMonth() + 1;
  const currentRealYear = now.getFullYear();

  const setPeriod = (start: number, end: number, yr: number = year) => {
    const s = Math.min(start, end);
    const e = Math.max(start, end);
    if (onPeriodChange) {
      onPeriodChange(s, e, yr);
    } else {
      onMonthChange(s, e);
      if (yr !== year) onYearChange(yr);
    }
  };

  const handleMonthGridClick = (mNum: number) => {
    if (rangeAnchor === null) {
      setRangeAnchor(mNum);
      setPeriod(mNum, mNum, year);
    } else {
      setPeriod(rangeAnchor, mNum, year);
      setRangeAnchor(null);
    }
  };

  const titleMap: Record<string, string> = {
    overview: "Overview & Analisis Keuangan",
    transactions: "Daftar Transaksi & Peringkat Belanja",
    incoming: "Daftar Transaksi Masuk (POS & Platform)",
    accounting: "Laporan & Analisis Akuntansi",
    "laporan-umum": "Laporan Umum Operasional",
    master: "Katalog Master Item",
    menus: "Database Menu / Produk & HPP",
    suppliers: "Master Supplier / Toko & Kurir",
    "supplier-detail": "Detail Toko & Histori Belanja",
    inventaris: "Inventaris Aset Tetap & Penyusutan",
    "tukar-cash-ongkir": "Tukar Cash & Ongkir Kurir",
    "bank-transfers": "Pemindahan Dana Antar Rekening",
    "transaksi-lanjutan": "Modal, Pinjaman, Kasbon & Non-Rutin",
    talangan: "Daftar Talangan (Reimbursement)",
    unpaid: "Daftar Tagihan Belum Lunas (Tempo)",
    requests: "Pengajuan Belanja",
    approval: "Approval Belanja (Manager / Owner)",
    purchasing: "Purchasing & Order Supplier",
    gudang: "Gudang & Penerimaan Barang",
    produksi: "Catatan Produksi Dapur",
    "opname-etalase": "Opname Etalase Harian",
    "stok-bahan": "Stok Bahan Baku & Opname Gudang",
    users: "Manajemen User & Hak Akses",
    config: "Konfigurasi Sistem",
    "ai-chat": "Asisten AI Keuangan",
  };

  const breadcrumbMap: Record<string, { hub: string; sub: string; mobileSub?: string }> = {
    overview: { hub: "Kas & Pengeluaran", sub: "Overview Kas" },
    transactions: { hub: "Kas & Pengeluaran", sub: "Semua Transaksi", mobileSub: "Transaksi" },
    unpaid: { hub: "Kas & Pengeluaran", sub: "Tagihan Belum Lunas", mobileSub: "Belum Lunas" },
    talangan: { hub: "Kas & Pengeluaran", sub: "Talangan Staff", mobileSub: "Talangan" },
    "tukar-cash-ongkir": { hub: "Kas & Pengeluaran", sub: "Kurir & Kasir" },
    "bank-transfers": { hub: "Kas & Pengeluaran", sub: "Pemindahan Dana", mobileSub: "Transfer Dana" },
    "transaksi-lanjutan": { hub: "Kas & Pengeluaran", sub: "Modal, Pinjaman & Kasbon", mobileSub: "Modal & Pinjaman" },
    incoming: { hub: "Kas & Pengeluaran", sub: "Uang Masuk POS", mobileSub: "Uang Masuk" },
    requests: { hub: "Alur Pengadaan", sub: "Pengajuan Belanja", mobileSub: "Pengajuan" },
    approval: { hub: "Alur Pengadaan", sub: "Approval Owner", mobileSub: "Approval" },
    purchasing: { hub: "Alur Pengadaan", sub: "Pemesanan PO", mobileSub: "Pemesanan" },
    gudang: { hub: "Alur Pengadaan", sub: "Penerimaan Gudang", mobileSub: "Gudang" },
    produksi: { hub: "Operasional Dapur", sub: "Catatan Produksi", mobileSub: "Produksi" },
    "opname-etalase": { hub: "Operasional Etalase", sub: "Opname Etalase", mobileSub: "Opname" },
    "stok-bahan": { hub: "Operasional Gudang", sub: "Stok Bahan Baku", mobileSub: "Stok Bahan" },
    master: { hub: "Katalog & Margin", sub: "Item & Satuan" },
    menus: { hub: "Katalog & Margin", sub: "Menu & Resep HPP", mobileSub: "Menu HPP" },
    suppliers: { hub: "Katalog & Margin", sub: "Supplier & Toko", mobileSub: "Supplier" },
    "supplier-detail": { hub: "Katalog & Margin", sub: "Detail Toko" },
    inventaris: { hub: "Katalog & Margin", sub: "Inventaris Aset", mobileSub: "Aset" },
    accounting: { hub: "Laporan & Kontrol", sub: "Laporan Akuntansi", mobileSub: "Akuntansi" },
    "laporan-umum": { hub: "Laporan & Kontrol", sub: "Laporan Umum" },
    users: { hub: "Laporan & Kontrol", sub: "Manajemen User & Akses", mobileSub: "User & Akses" },
    config: { hub: "Laporan & Kontrol", sub: "Pengaturan Sistem", mobileSub: "Pengaturan" },
    "ai-chat": { hub: "Asisten AI", sub: "Tanya Data Keuangan", mobileSub: "Asisten AI" },
  };

  const currentBreadcrumb = breadcrumbMap[activeTab] || { hub: "Dashboard", sub: titleMap[activeTab] || "Overview" };

  useEffect(() => {
    document.title = `${currentBreadcrumb.sub} · Catatan Kerja`;
  }, [currentBreadcrumb.sub]);

  const currentYear = new Date().getFullYear();
  const availableYears = [currentYear - 2, currentYear - 1, currentYear, currentYear + 1];

  const totalAlerts = unpaidCount + reimburseCount;

  const roleBadgeMap: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
    admin: {
      label: "Owner",
      icon: <Crown className="w-3 h-3 shrink-0" />,
      color: "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border-[var(--brand-soft-border)]",
    },
    manager: {
      label: "Staff Manager",
      icon: <Briefcase className="w-3 h-3 shrink-0" />,
      color: "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border-[var(--brand-soft-border)]",
    },
    accountant: {
      label: "Akuntan",
      icon: <Scale className="w-3 h-3 shrink-0" />,
      color: "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border-[var(--signal-cleared-border)]",
    },
    purchasing: {
      label: "Purchasing",
      icon: <ShoppingBasket className="w-3 h-3 shrink-0" />,
      color: "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border-[var(--signal-cleared-border)]",
    },
    warehouse: {
      label: "Gudang",
      icon: <PackageCheck className="w-3 h-3 shrink-0" />,
      color: "bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border-[var(--signal-transfer-border)]",
    },
    staff: {
      label: "Staf Produksi",
      icon: <ChefHat className="w-3 h-3 shrink-0" />,
      color: "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)]",
    },
    admin_input: {
      label: "Admin Akuntan",
      icon: <PenTool className="w-3 h-3 shrink-0" />,
      color: "bg-[var(--ledger-recessed)] text-[var(--ledger-ink)] border-[color:var(--ledger-hairline)]",
    },
  };

  const currentRoleBadge = roleBadgeMap[userRole || "admin"] || roleBadgeMap.admin;
  const roleMeta = getRolePortalMeta(userRole);
  const canAddExpense = !userRole || userRole === "admin" || userRole === "admin_input" || userRole === "purchasing";
  const canViewAlerts = !userRole || userRole === "admin" || userRole === "admin_input" || userRole === "purchasing";
  const showMobilePeriod = !userRole || userRole === "admin" || userRole === "accountant" || userRole === "admin_input" || userRole === "purchasing";
  const isOwnerRole = !userRole || userRole === "admin";
  const isTgActive = isOwnerRole || telegramConnected;

  return (
    <header
      className="sticky top-0 z-20 flex min-h-14 md:h-16 shrink-0 items-center justify-between border-b border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]/95 px-2.5 sm:px-5 backdrop-blur-md transition-colors duration-150 md:px-6"
      style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
    >
      {/* Left: Sidebar Trigger (Desktop) & Contextual Mobile Sub-Menu Switcher */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <Tooltip>
          <TooltipTrigger asChild>
            <SidebarTrigger
              aria-label={isSidebarExpanded ? "Lipat sidebar" : "Buka sidebar"}
              className="hidden md:inline-flex h-9 w-9 shrink-0 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-muted)] hover:bg-[var(--ledger-recessed)] hover:text-[var(--ledger-ink)]"
            >
              {isSidebarExpanded ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </SidebarTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" sideOffset={8} hidden={isMobile}>
            <div className="flex items-center gap-2 text-xs">
              <span className="font-medium">
                {isSidebarExpanded ? "Lipat sidebar" : "Buka sidebar"}
              </span>
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                ⌘B
              </kbd>
            </div>
          </TooltipContent>
        </Tooltip>
        <Separator orientation="vertical" className="hidden md:block h-5 shrink-0 bg-[var(--ledger-hairline)]" />
        {/* Mobile PWA Topbar: Tappable Judul Sub-Menu saat terautentikasi, teks statis saat belum */}
        {onOpenMobileSubMenu ? (
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={onOpenMobileSubMenu}
            aria-label={`Buka sub-menu ${currentBreadcrumb.mobileSub || currentBreadcrumb.sub}`}
            className="sm:hidden ledger-press min-h-[44px] pr-1.5 -ml-0.5 rounded-xl flex items-center gap-2 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BrandMark size={27} className="shrink-0" />
            <div className="min-w-0">
              <span className="flex items-center gap-1 text-[13px] font-bold text-[var(--ledger-ink)] leading-tight">
                <span className="truncate">{currentBreadcrumb.mobileSub || currentBreadcrumb.sub}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--brand-accent-ink)] shrink-0" />
              </span>
              <span className="block text-[10.5px] font-medium text-[var(--ledger-muted)] leading-tight truncate">
                {username || roleMeta.fallbackName} · {roleMeta.badge}
              </span>
            </div>
          </button>
        ) : (
          <div className="sm:hidden min-h-[44px] pr-1.5 -ml-0.5 flex items-center gap-2 min-w-0">
            <BrandMark size={27} className="shrink-0" />
            <div className="min-w-0">
              <span className="block text-[13px] font-bold text-[var(--ledger-ink)] leading-tight truncate">
                {currentBreadcrumb.mobileSub || currentBreadcrumb.sub}
              </span>
              <span className="block text-[10.5px] font-medium text-[var(--ledger-muted)] leading-tight truncate">
                Catatan Kerja · Operasional
              </span>
            </div>
          </div>
        )}
        {/* Desktop Breadcrumb */}
        <div className="hidden sm:flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-semibold text-[var(--ledger-muted)] hidden lg:inline shrink-0">
            {currentBreadcrumb.hub}
          </span>
          <span className="text-[var(--ledger-hairline)] hidden lg:inline text-xs font-bold">/</span>
          <h1 className="font-bold text-base text-[var(--ledger-ink)] leading-tight truncate">
            {currentBreadcrumb.sub}
          </h1>
          <Badge
            variant="outline"
            className={`text-[10px] font-semibold hidden xl:inline-flex items-center gap-1 shrink-0 ${currentRoleBadge.color}`}
          >
            {currentRoleBadge.icon}
            <span>{currentRoleBadge.label}</span>
          </Badge>
        </div>
      </div>

      {/* Right Controls */}
      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        {/* Status Pill Telegram: di mobile hanya tampil saat belum aktif agar header tidak sesak */}
        {staffId && onOpenTelegramConnect ? (
          <button
            type="button"
            onClick={onOpenTelegramConnect}
            className={`${isTgActive ? "hidden sm:inline-flex" : "inline-flex"} items-center h-8 sm:h-7 px-2 rounded-full border text-[11px] font-semibold shrink-0 transition-colors ${
              isTgActive
                ? "border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)]"
                : "border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]"
            }`}
          >
            {isTgActive ? "TG Aktif" : "TG Wajib"}
          </button>
        ) : (
          <span className="hidden sm:inline-flex items-center h-7 px-2 rounded-full border border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] text-[11px] font-semibold shrink-0">
            TG Aktif
          </span>
        )}

        {/* Multi-Month Range & Year Picker Popover */}
        <Popover open={isPeriodOpen} onOpenChange={setIsPeriodOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className={`${showMobilePeriod ? "inline-flex" : "hidden sm:inline-flex"} h-11 sm:h-9 px-2.5 sm:px-3 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] gap-1 sm:gap-1.5 hover:bg-[var(--ledger-recessed)]`}
            >
              <Calendar className="w-3.5 h-3.5 text-[var(--brand-accent-ink)] shrink-0" />
              {month === effectiveMonthEnd ? (
                <>
                  <span className="hidden sm:inline">
                    {MONTH_NAMES[month - 1]} {year}
                  </span>
                  <span className="sm:hidden text-[11.5px]">
                    {MONTH_NAMES[month - 1].slice(0, 3)} '{String(year).slice(-2)}
                  </span>
                </>
              ) : (
                <>
                  <span className="hidden sm:inline">
                    {MONTH_NAMES[month - 1].slice(0, 3)} - {MONTH_NAMES[effectiveMonthEnd - 1].slice(0, 3)} {year}
                  </span>
                  <span className="sm:hidden text-[11.5px]">
                    {MONTH_NAMES[month - 1].slice(0, 3)}-{MONTH_NAMES[effectiveMonthEnd - 1].slice(0, 3)} '{String(year).slice(-2)}
                  </span>
                  <Badge
                    variant="secondary"
                    className="text-[10px] px-1.5 py-0 h-4 font-mono hidden md:inline-flex bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border-none"
                  >
                    {Math.abs(effectiveMonthEnd - month) + 1} bln
                  </Badge>
                </>
              )}
              <ChevronDown className="w-3.5 h-3.5 text-[var(--ledger-muted)] shrink-0" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-[min(340px,calc(100vw-1.25rem))] sm:w-[380px] rounded-2xl border border-[color:var(--ledger-hairline)] p-3 sm:p-4 shadow-xl bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
          >
            <div className="flex items-center justify-between pb-2 border-b border-[color:var(--ledger-hairline)] mb-2.5">
              <div>
                <h4 className="text-xs font-bold text-[var(--ledger-ink)]">
                  Filter Periode Laporan &amp; Data
                </h4>
                <p className="text-[11px] text-[var(--ledger-muted)]">
                  Pilih satu bulan atau rentang multi-bulan (mis. Jan - Jul)
                </p>
              </div>
              <Badge
                variant="outline"
                className="text-[11px] font-mono font-semibold bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border-[var(--brand-soft-border)]"
              >
                {month === effectiveMonthEnd
                  ? `${MONTH_NAMES[month - 1]} ${year}`
                  : `${MONTH_NAMES[month - 1].slice(0, 3)} - ${MONTH_NAMES[effectiveMonthEnd - 1].slice(0, 3)} ${year}`}
              </Badge>
            </div>

            {/* Quick Presets */}
            <div className="mb-3">
              <span className="text-[10px] font-semibold text-[var(--ledger-muted)] block mb-1.5">
                Preset Periode
              </span>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => setPeriod(currentRealMonth, currentRealMonth, currentRealYear)}
                >
                  Bulan Ini
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => {
                    const prevMonth = currentRealMonth === 1 ? 12 : currentRealMonth - 1;
                    const prevYear = currentRealMonth === 1 ? currentRealYear - 1 : currentRealYear;
                    setPeriod(prevMonth, prevMonth, prevYear);
                  }}
                >
                  Bulan Lalu
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => setPeriod(1, 3, year)}
                >
                  Q1
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => setPeriod(4, 6, year)}
                >
                  Q2
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => setPeriod(7, 9, year)}
                >
                  Q3
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => setPeriod(10, 12, year)}
                >
                  Q4
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => setPeriod(1, 6, year)}
                >
                  Sem. 1
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                  onClick={() => setPeriod(7, 12, year)}
                >
                  Sem. 2
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] px-1.5 font-medium text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] col-span-2 sm:col-span-2"
                  onClick={() => setPeriod(1, 12, year)}
                >
                  1 Tahun (Jan - Des)
                </Button>
              </div>
            </div>

            {/* Dari Bulan / Sampai Bulan Dropdowns */}
            <div className="grid grid-cols-2 gap-2 mb-3 bg-[var(--ledger-recessed)] p-2 rounded-xl border border-[color:var(--ledger-hairline)]">
              <div>
                <label className="text-[10px] font-semibold text-[var(--ledger-muted)] block mb-1">
                  Dari Bulan
                </label>
                <select
                  value={month}
                  onChange={(e) => {
                    const newStart = parseInt(e.target.value, 10);
                    const newEnd = Math.max(newStart, effectiveMonthEnd);
                    setPeriod(newStart, newEnd, year);
                  }}
                  className="w-full h-8 text-xs font-medium rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] px-2 outline-none focus:ring-1 focus:ring-ring"
                >
                  {MONTH_NAMES.map((name, idx) => (
                    <option key={name} value={idx + 1}>
                      {idx + 1}. {name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-semibold text-[var(--ledger-muted)] block mb-1">
                  Sampai Bulan
                </label>
                <select
                  value={effectiveMonthEnd}
                  onChange={(e) => {
                    const newEnd = parseInt(e.target.value, 10);
                    const newStart = Math.min(month, newEnd);
                    setPeriod(newStart, newEnd, year);
                  }}
                  className="w-full h-8 text-xs font-medium rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] px-2 outline-none focus:ring-1 focus:ring-ring"
                >
                  {MONTH_NAMES.map((name, idx) => (
                    <option key={name} value={idx + 1}>
                      {idx + 1}. {name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Interactive 12-Month Range Grid */}
            <div className="mb-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[10px] font-semibold text-[var(--ledger-muted)]">
                  Pilih Pada Grid Bulan {rangeAnchor !== null && "(Pilih Bulan Akhir...)"}
                </span>
                {rangeAnchor !== null && (
                  <button
                    type="button"
                    onClick={() => setRangeAnchor(null)}
                    className="text-[10px] text-[var(--signal-unpaid)] hover:underline font-semibold"
                  >
                    Batal
                  </button>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {MONTH_NAMES.map((mName, idx) => {
                  const mNum = idx + 1;
                  const isRangeStart = mNum === month;
                  const isRangeEnd = mNum === effectiveMonthEnd;
                  const isInRange = mNum >= month && mNum <= effectiveMonthEnd;
                  const isAnchor = mNum === rangeAnchor;

                  let styleClass = "bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]";
                  if (isAnchor) {
                    styleClass = "bg-[#9A5A0A] text-white dark:bg-[#F2B45A] dark:text-[#181C24] border-transparent font-bold ring-2 ring-[var(--brand-accent-ink)]";
                  } else if (isRangeStart && isRangeEnd) {
                    styleClass = "bg-[var(--brand-accent)] text-white border-[var(--brand-accent)] font-bold";
                  } else if (isRangeStart || isRangeEnd) {
                    styleClass = "bg-[var(--brand-accent)] text-white border-[var(--brand-accent)] font-bold";
                  } else if (isInRange) {
                    styleClass = "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border-[var(--brand-soft-border)] font-semibold";
                  }

                  return (
                    <button
                      key={mName}
                      type="button"
                      onClick={() => handleMonthGridClick(mNum)}
                      className={`text-xs py-1.5 px-1 rounded-lg border text-center transition-colors ${styleClass}`}
                    >
                      {mName.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Year Selector & Done Button */}
            <div className="flex items-center justify-between pt-2.5 border-t border-[color:var(--ledger-hairline)]">
              <div className="flex items-center gap-1">
                <span className="text-[11px] text-[var(--ledger-muted)] font-medium mr-1">Tahun:</span>
                {availableYears.map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => {
                      if (onPeriodChange) {
                        onPeriodChange(month, effectiveMonthEnd, yr);
                      } else {
                        onYearChange(yr);
                      }
                    }}
                    className={`text-xs px-2 py-0.5 rounded-md transition-colors ${
                      yr === year
                        ? "bg-[var(--ledger-ink)] text-[var(--ledger-surface)] font-semibold"
                        : "text-[var(--ledger-muted)] hover:bg-[var(--ledger-recessed)] hover:text-[var(--ledger-ink)]"
                    }`}
                  >
                    {yr}
                  </button>
                ))}
              </div>
              <Button
                type="button"
                size="sm"
                className="h-7 px-3 text-xs font-semibold rounded-lg bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                onClick={() => setIsPeriodOpen(false)}
              >
                Tutup
              </Button>
            </div>
          </PopoverContent>
        </Popover>

        {/* Operational Alerts / Notifications Popover */}
        {canViewAlerts && (
          <Popover open={isAlertsOpen} onOpenChange={setIsAlertsOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="relative h-11 w-11 sm:h-9 sm:w-9 p-0 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                title="Notifikasi & Perhatian"
                aria-label="Notifikasi dan perhatian operasional"
              >
                <Bell className="w-4 h-4" />
                {totalAlerts > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] px-1 items-center justify-center rounded-full bg-[#B4232C] dark:bg-[#F27B82] text-[9px] font-bold text-white dark:text-[#181C24]">
                    {totalAlerts}
                  </span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="w-[min(320px,calc(100vw-1.25rem))] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] p-3 shadow-xl space-y-3"
            >
              <div className="flex items-center justify-between border-b border-[color:var(--ledger-hairline)] pb-2">
                <h2 className="text-xs font-bold text-[var(--ledger-ink)]">
                  Perhatian Operasional
                </h2>
                <span className="text-[10px] text-[var(--ledger-muted)] font-medium">
                  {MONTH_NAMES[month - 1]} {year}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                {unpaidCount > 0 ? (
                  <div className="rounded-lg border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] p-2.5 space-y-1.5">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-[var(--signal-dp)] shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-[var(--ledger-ink)]">
                          {unpaidCount} Tagihan Belum Lunas
                        </div>
                        <div className="text-[11px] text-[var(--signal-dp)] font-semibold tabular-nums" title={formatRupiah(unpaidTotal)}>
                          Total <span className="sm:hidden">{formatRupiahCompact(unpaidTotal)}</span><span className="hidden sm:inline">{formatRupiah(unpaidTotal)}</span>
                        </div>
                      </div>
                    </div>
                    {onFilterUnpaid && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setIsAlertsOpen(false);
                          onFilterUnpaid();
                        }}
                        className="w-full h-7 text-[11px] rounded-md border-[var(--signal-dp-border)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                      >
                        Buka Daftar Belum Lunas
                      </Button>
                    )}
                  </div>
                ) : null}

                {reimburseCount > 0 ? (
                  <div className="rounded-lg border border-[var(--signal-talangan-border)] bg-[var(--signal-talangan-soft)] p-2.5 space-y-1.5">
                    <div className="flex items-start gap-2">
                      <Receipt className="w-4 h-4 text-[var(--signal-talangan)] shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-[var(--ledger-ink)]">
                          {reimburseCount} Klaim Talangan
                        </div>
                        <div className="text-[11px] text-[var(--signal-talangan)] font-medium">
                          Menunggu verifikasi penggantian
                        </div>
                      </div>
                    </div>
                    {onFilterReimburse && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setIsAlertsOpen(false);
                          onFilterReimburse();
                        }}
                        className="w-full h-7 text-[11px] rounded-md border-[var(--signal-talangan-border)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                      >
                        Tampilkan Klaim Talangan
                      </Button>
                    )}
                  </div>
                ) : null}

                {unpaidCount === 0 && reimburseCount === 0 && (
                  <div className="flex items-center gap-2 py-3 text-[var(--signal-cleared)]">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span className="text-xs font-medium">
                      Semua tagihan dan catatan bulan ini dalam kondisi rapi.
                    </span>
                  </div>
                )}
              </div>
            </PopoverContent>
          </Popover>
        )}

        {/* Background Action Queue Popover (Owner only) */}
        {isOwnerRole && <BackgroundQueuePopover />}

        {/* Theme Dark/Light Mode Toggle (Desktop/Tablet) */}
        <Button
          variant="outline"
          size="sm"
          onClick={onToggleDarkMode}
          className="hidden sm:inline-flex h-9 w-9 p-0 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
          title={isDarkMode ? "Beralih ke Mode Terang" : "Beralih ke Mode Gelap"}
          aria-label={isDarkMode ? "Beralih ke Mode Terang" : "Beralih ke Mode Gelap"}
        >
          {isDarkMode ? (
            <Sun className="w-4 h-4 text-[var(--signal-dp)]" />
          ) : (
            <Moon className="w-4 h-4 text-[var(--ledger-muted)]" />
          )}
        </Button>

        {/* Mobile Account Avatar Popover */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Akun & Tema"
              className="md:hidden h-11 w-11 p-0 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] font-bold text-xs shrink-0"
            >
              {(username || (onOpenMobileSubMenu ? currentRoleBadge.label : "CK") || "CK").slice(0, 2).toUpperCase()}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56 rounded-xl">
            <DropdownMenuLabel className="space-y-0.5">
              <div className="text-xs font-bold text-[var(--ledger-ink)] truncate">
                {username || (onOpenMobileSubMenu ? currentRoleBadge.label : "Catatan Kerja")}
              </div>
              <div className="text-[11px] font-medium text-[var(--ledger-muted)]">
                {onOpenMobileSubMenu ? `${currentRoleBadge.label} · ${roleMeta.badge}` : "Pengaturan Tampilan"}
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {onOpenMobileSubMenu && (
              <DropdownMenuItem onClick={onOpenMobileSubMenu} className="gap-2 cursor-pointer min-h-[38px]">
                <LayoutGrid className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                <span>Semua Sub-Menu &amp; Fitur</span>
              </DropdownMenuItem>
            )}
            {staffId && onOpenTelegramConnect && (
              <DropdownMenuItem onClick={onOpenTelegramConnect} className="gap-2 cursor-pointer min-h-[38px]">
                <Send className="w-3.5 h-3.5" />
                <span>{telegramConnected ? "Telegram Terhubung" : "Hubungkan Telegram"}</span>
              </DropdownMenuItem>
            )}
            {onOpenPasskeyManager && (
              <DropdownMenuItem onClick={onOpenPasskeyManager} className="gap-2 cursor-pointer min-h-[38px]">
                <Fingerprint className="w-3.5 h-3.5" />
                <span>Sidik Jari / Passkey</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={onToggleDarkMode} className="gap-2 cursor-pointer min-h-[38px]">
              {isDarkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{isDarkMode ? "Mode Terang" : "Mode Gelap"}</span>
            </DropdownMenuItem>
            {onLogout && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={onLogout}
                  className="gap-2 text-[var(--signal-unpaid)] focus:text-[var(--signal-unpaid)] cursor-pointer min-h-[38px]"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Keluar Akun</span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Primary Action Button (Desktop/Tablet only, on mobile FAB is used) */}
        {canAddExpense && (
          <Button
            onClick={onOpenAddExpense}
            size="sm"
            className="hidden sm:inline-flex h-9 px-3.5 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-xs shadow-xs gap-1.5 ledger-press"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Catat Pengeluaran</span>
          </Button>
        )}
      </div>
    </header>
  );
}
