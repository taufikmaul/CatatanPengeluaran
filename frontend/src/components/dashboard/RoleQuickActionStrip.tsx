import React from "react";
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  CalendarClock,
  CheckCircle2,
  ChefHat,
  ClipboardCheck,
  FileWarning,
  Plus,
  QrCode,
  Scale,
  ShoppingBag,
  Sparkles,
  Store,
  Users,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatRupiah, formatRupiahCompact } from "@/lib/formatters";
import type { AppTab } from "@/lib/roleAccess";

interface QuickActionDef {
  id: string;
  label: string;
  icon: React.ReactNode;
  primary?: boolean;
  onClick: () => void;
}

interface KpiCardDef {
  title: string;
  value: string;
  sub: string;
  tone?: "normal" | "warn" | "ok";
  onClick?: () => void;
}

export interface RoleQuickActionStripProps {
  userRole?: string | null;
  activeTab: AppTab;
  pendingApprovalCount?: number;
  purchasingReadyCount?: number;
  draftWarningCount?: number;
  isDraftFilterActive?: boolean;
  totalPengeluaran?: number;
  expenseCount?: number;
  unpaidCount?: number;
  unpaidTotal?: number;
  onNavigate: (tab: Exclude<AppTab, "supplier-detail">) => void;
  onOpenQrScanner: () => void;
  onOpenAddExpense: () => void;
  onToggleDraftFilter: () => void;
}

const HOME_TAB_BY_ROLE: Record<string, AppTab> = {
  admin: "overview",
  manager: "stok-bahan",
  staff: "stok-bahan",
  warehouse: "gudang",
  purchasing: "purchasing",
  admin_input: "transactions",
  accountant: "accounting",
};

const HEADER_COPY: Record<string, { title: string; subtitle: string }> = {
  staff: {
    title: "Rak & Stok Bahan · Akses Cepat Staff",
    subtitle: "Scan QR rak untuk ambil, kembalikan, restock, waste, atau opname stok.",
  },
  manager: {
    title: "Manajemen Rak & Cetak QR · Staff Manager",
    subtitle: "Kelola rak bahan & display etalase, atur isi rak, dan cetak stiker QR.",
  },
  warehouse: {
    title: "Penerimaan Barang Datang · Bagian Gudang",
    subtitle: "Verifikasi qty fisik terhadap PO Purchasing, lalu tempatkan ke rak.",
  },
  purchasing: {
    title: "Antrean Purchasing & List Belanja Disetujui",
    subtitle: "Eksekusi pembelian barang disetujui Owner, pilih vendor, dan pantau pengiriman.",
  },
  admin_input: {
    title: "Daftar Transaksi Harian · Admin Akuntan",
    subtitle: "Catat pengeluaran & kas masuk, lalu konfirmasi draft struk yang masuk.",
  },
  accountant: {
    title: "Akuntansi & Laporan SAK EMKM · Akuntan",
    subtitle: "Review buku besar, jurnal penyesuaian, pelunasan tempo, dan laporan keuangan.",
  },
  admin: {
    title: "Ringkasan Owner · Kendali Operasional & Kas",
    subtitle: "Pantau kas, setujui request belanja, kelola akun staf, atau tanya Asisten AI.",
  },
};

export const RoleQuickActionStrip: React.FC<RoleQuickActionStripProps> = ({
  userRole,
  activeTab,
  pendingApprovalCount = 0,
  purchasingReadyCount = 0,
  draftWarningCount = 0,
  isDraftFilterActive = false,
  totalPengeluaran = 0,
  expenseCount = 0,
  unpaidCount = 0,
  unpaidTotal = 0,
  onNavigate,
  onOpenQrScanner,
  onOpenAddExpense,
  onToggleDraftFilter,
}) => {
  const role = userRole || "admin";
  if (HOME_TAB_BY_ROLE[role] !== activeTab) {
    return null;
  }

  const copy = HEADER_COPY[role];
  if (!copy) return null;

  const actions: QuickActionDef[] = (() => {
    if (role === "staff") {
      return [
        {
          id: "qr",
          label: "Scan QR Rak",
          icon: <QrCode className="w-3.5 h-3.5" />,
          primary: true,
          onClick: onOpenQrScanner,
        },
        {
          id: "req",
          label: "Request Belanja",
          icon: <ShoppingBag className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("requests"),
        },
        {
          id: "prod",
          label: "Catat Produksi",
          icon: <ChefHat className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("produksi"),
        },
      ];
    }
    if (role === "manager") {
      return [
        {
          id: "qr",
          label: "Scan QR Rak",
          icon: <QrCode className="w-3.5 h-3.5" />,
          primary: true,
          onClick: onOpenQrScanner,
        },
        {
          id: "req",
          label: "Request & Gudang",
          icon: <ShoppingBag className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("requests"),
        },
        {
          id: "opname",
          label: "Opname Etalase",
          icon: <ClipboardCheck className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("opname-etalase"),
        },
      ];
    }
    if (role === "warehouse") {
      return [
        {
          id: "qr",
          label: "Scan QR Restock",
          icon: <QrCode className="w-3.5 h-3.5" />,
          primary: true,
          onClick: onOpenQrScanner,
        },
        {
          id: "rak",
          label: "Rak & Stok Bahan",
          icon: <Boxes className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("stok-bahan"),
        },
        {
          id: "prod",
          label: "Catatan Produksi",
          icon: <ChefHat className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("produksi"),
        },
      ];
    }
    if (role === "purchasing") {
      return [
        {
          id: "req",
          label: `List Belanja (${purchasingReadyCount})`,
          icon: <ShoppingBag className="w-3.5 h-3.5" />,
          primary: true,
          onClick: () => onNavigate("requests"),
        },
        {
          id: "sup",
          label: "Vendor / Supplier",
          icon: <Store className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("suppliers"),
        },
        {
          id: "stok",
          label: "Cek Stok Alert",
          icon: <Boxes className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("stok-bahan"),
        },
      ];
    }
    if (role === "admin_input") {
      return [
        {
          id: "add",
          label: "+ Input Pengeluaran",
          icon: <Plus className="w-3.5 h-3.5" />,
          primary: true,
          onClick: onOpenAddExpense,
        },
        {
          id: "in",
          label: "+ Kas Masuk",
          icon: <Wallet className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("incoming"),
        },
        {
          id: "draft",
          label: isDraftFilterActive
            ? "Tampilkan Semua"
            : `Draft Struk (${draftWarningCount})`,
          icon: <FileWarning className="w-3.5 h-3.5" />,
          onClick: onToggleDraftFilter,
        },
      ];
    }
    if (role === "accountant") {
      return [
        {
          id: "lr",
          label: "Laporan Laba Rugi",
          icon: <Scale className="w-3.5 h-3.5" />,
          primary: true,
          onClick: () => onNavigate("accounting"),
        },
        {
          id: "unpaid",
          label: unpaidCount > 0 ? `Tempo (${unpaidCount})` : "Pelunasan Tempo",
          icon: <CalendarClock className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("unpaid"),
        },
        {
          id: "rep",
          label: "Laporan Umum",
          icon: <BarChart3 className="w-3.5 h-3.5" />,
          onClick: () => onNavigate("laporan-umum"),
        },
      ];
    }
    return [
      {
        id: "approval",
        label:
          pendingApprovalCount > 0
            ? `Approve ${pendingApprovalCount} Request`
            : "Approval Belanja",
        icon: <CheckCircle2 className="w-3.5 h-3.5" />,
        primary: true,
        onClick: () => onNavigate("approval"),
      },
      {
        id: "users",
        label: "Kelola Staf & Telegram",
        icon: <Users className="w-3.5 h-3.5" />,
        onClick: () => onNavigate("users"),
      },
      {
        id: "ai",
        label: "Tanya Asisten AI",
        icon: <Sparkles className="w-3.5 h-3.5" />,
        onClick: () => onNavigate("ai-chat"),
      },
    ];
  })();

  const kpiCards: KpiCardDef[] = (() => {
    if (role === "admin_input") {
      return [
        {
          title: "Pengeluaran Periode Ini",
          value: formatRupiahCompact(totalPengeluaran),
          sub: `${expenseCount} transaksi tercatat (${formatRupiah(totalPengeluaran)})`,
          tone: "normal",
        },
        {
          title: "Menunggu Konfirmasi Draft",
          value: `${draftWarningCount} Draft`,
          sub:
            draftWarningCount > 0
              ? "Klik untuk filter draft konfirmasi kemasan"
              : "Semua transaksi sudah terkonfirmasi",
          tone: draftWarningCount > 0 ? "warn" : "ok",
          onClick: draftWarningCount > 0 ? onToggleDraftFilter : undefined,
        },
        {
          title: "Tagihan Tempo / Belum Lunas",
          value: `${unpaidCount} Nota`,
          sub: unpaidCount > 0 ? formatRupiahCompact(unpaidTotal) : "Nihil",
          tone: unpaidCount > 0 ? "warn" : "ok",
        },
      ];
    }
    if (role === "purchasing") {
      return [
        {
          title: "Siap Dipesan (Approved)",
          value: `${purchasingReadyCount} Request`,
          sub: "Sudah disetujui Owner",
          tone: purchasingReadyCount > 0 ? "warn" : "ok",
        },
        {
          title: "Menunggu Approval Owner",
          value: `${pendingApprovalCount} Request`,
          sub: "Belum siap PO",
          tone: "normal",
        },
        {
          title: "Akses Cepat Purchasing",
          value: "PO & Vendor",
          sub: "Kelola supplier dan order di bawah",
          tone: "ok",
          onClick: () => onNavigate("suppliers"),
        },
      ];
    }
    return [];
  })();

  return (
    <section
      aria-label="Ringkasan dan aksi cepat peran"
      className="space-y-2.5"
    >
      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3 sm:px-4 sm:py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-xs sm:text-sm font-bold text-[var(--ledger-ink)] truncate">
            {copy.title}
          </h2>
          <p className="text-[11px] text-[var(--ledger-muted)] leading-snug">
            {copy.subtitle}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {actions.map((act) => (
            <Button
              key={act.id}
              type="button"
              size="sm"
              variant={act.primary ? "default" : "outline"}
              onClick={act.onClick}
              className={
                act.primary
                  ? "min-h-[38px] sm:min-h-[34px] px-3 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white text-xs font-semibold gap-1.5"
                  : "min-h-[38px] sm:min-h-[34px] px-3 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] text-xs font-semibold gap-1.5"
              }
            >
              {act.icon}
              <span>{act.label}</span>
            </Button>
          ))}
        </div>
      </div>

      {kpiCards.length > 0 && (
        <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden grid grid-cols-3 divide-x divide-[color:var(--ledger-hairline)] sm:hidden">
          {kpiCards.map((card) => (
            <button
              key={card.title}
              type="button"
              disabled={!card.onClick}
              onClick={card.onClick}
              className={`px-2.5 py-2 text-left min-w-0 ${
                card.onClick ? "ledger-press cursor-pointer" : "cursor-default"
              }`}
            >
              <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
                {card.title}
              </span>
              <span
                className={`block mt-0.5 text-xs font-bold tabular-nums truncate ${
                  card.tone === "warn"
                    ? "text-[var(--signal-dp)]"
                    : "text-[var(--ledger-ink)]"
                }`}
              >
                {card.value}
              </span>
            </button>
          ))}
        </div>
      )}

      {kpiCards.length > 0 && (
        <div className="hidden sm:grid sm:grid-cols-3 gap-2.5">
          {kpiCards.map((card) => (
            <Card
              key={card.title}
              onClick={card.onClick}
              className={`rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3 ${
                card.onClick ? "cursor-pointer hover:border-[var(--brand-accent)] transition-colors" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--ledger-muted)]">
                <span className="truncate">{card.title}</span>
                {card.tone === "warn" && (
                  <AlertTriangle className="w-3.5 h-3.5 text-[var(--signal-dp)] shrink-0" />
                )}
              </div>
              <div className="mt-1 text-base sm:text-lg font-bold text-[var(--ledger-ink)] tabular-nums">
                {card.value}
              </div>
              <div
                className={`mt-0.5 text-[11px] truncate ${
                  card.tone === "warn"
                    ? "text-[var(--signal-dp)] font-medium"
                    : card.tone === "ok"
                    ? "text-[var(--signal-cleared)] font-medium"
                    : "text-[var(--ledger-muted)]"
                }`}
              >
                {card.sub}
              </div>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
};
