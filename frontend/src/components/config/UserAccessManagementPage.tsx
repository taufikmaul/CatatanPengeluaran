import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listStaffAccounts } from "@/lib/api";
import type { UserRole } from "@/types";
import { StaffManagementSection } from "./StaffManagementSection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  CheckCircle2,
  Fingerprint,
  Settings,
  ShieldCheck,
  Users,
} from "lucide-react";
import { TelegramIcon } from "@/components/ui/TelegramIcon";

interface UserAccessManagementPageProps {
  onOpenConfig?: () => void;
}

const ROLE_MATRIX: Array<{
  role: UserRole;
  title: string;
  homeRoute: string;
  authMode: string;
  allowedModules: string[];
  restrictions: string;
}> = [
  {
    role: "staff",
    title: "Staff Biasa",
    homeRoute: "/stok-bahan",
    authMode: "Passkey / PIN Staf (+ Fallback Divisi)",
    allowedModules: [
      "QR Rak & Kartu Stok (6 aksi)",
      "Request & Penerimaan Belanja",
      "Catatan Produksi, Waste & Prepared",
      "Opname Etalase Harian",
    ],
    restrictions: "Non-akses keuangan, approval, master harga, user, & config.",
  },
  {
    role: "manager",
    title: "Staff Manager",
    homeRoute: "/stok-bahan",
    authMode: "Passkey / PIN Staf",
    allowedModules: [
      "Semua akses Staff Biasa",
      "Buat/Edit Rak Bahan & Display",
      "Tautkan Aset Fisik & Atur Layer Rak",
      "Cetak Stiker QR Rak & Monitor Blm Ditempatkan",
    ],
    restrictions: "Non-akses laporan keuangan, akuntansi, & manajemen user.",
  },
  {
    role: "warehouse",
    title: "Bagian Gudang",
    homeRoute: "/gudang",
    authMode: "Passkey / PIN Staf (+ Fallback Divisi)",
    allowedModules: [
      "Penerimaan Barang Datang PO",
      "Manajemen Rak, Aset Rak, & Opname Bahan",
      "Catatan Produksi & Inventaris Aset",
    ],
    restrictions: "Non-akses kas/pengeluaran, approval belanja, & config.",
  },
  {
    role: "purchasing",
    title: "Purchasing",
    homeRoute: "/purchasing",
    authMode: "Passkey / PIN Staf (+ Fallback Divisi)",
    allowedModules: [
      "List Belanja Disetujui & Order PO",
      "Manajemen Vendor / Supplier",
      "Transaksi Pembelian & Alert Stok Bahan",
    ],
    restrictions: "Non-akses approval Owner, akuntansi, & manajemen user.",
  },
  {
    role: "admin_input",
    title: "Admin Akuntan",
    homeRoute: "/transactions",
    authMode: "Passkey / PIN Staf (+ Fallback Divisi)",
    allowedModules: [
      "Input Transaksi Pengeluaran & Pemasukan",
      "Konfirmasi Draft Kemasan Struk",
      "Pengajuan Belanja",
    ],
    restrictions: "Non-akses laporan laba-rugi akuntansi, config, & hapus data.",
  },
  {
    role: "accountant",
    title: "Akuntan",
    homeRoute: "/accounting",
    authMode: "Passkey / PIN Staf",
    allowedModules: [
      "Transaksi Keuangan & Pelunasan Tempo/Talangan",
      "Jurnal Penyesuaian, Prepaid, & Buku Besar",
      "Laporan Akuntansi SAK EMKM & Laporan Umum",
    ],
    restrictions: "Non-akses approval belanja, manajemen staf, & pengaturan sistem.",
  },
  {
    role: "admin",
    title: "Owner / Admin Utama",
    homeRoute: "/",
    authMode: "PIN Telegram Owner / Passkey",
    allowedModules: [
      "Statistik Kas, Approval Belanja, Purchasing & Gudang",
      "Akuntansi Penuh, Manajemen User & Akses, Rak QR",
      "Asisten AI Keuangan & Konfigurasi Sistem",
    ],
    restrictions: "Akses penuh seluruh sistem (kendali utama).",
  },
];

export const UserAccessManagementPage: React.FC<UserAccessManagementPageProps> = ({
  onOpenConfig,
}) => {
  const [activeSubView, setActiveSubView] = useState<"accounts" | "matrix">("accounts");

  const { data: staffList = [] } = useQuery({
    queryKey: ["staff-accounts"],
    queryFn: () => listStaffAccounts(true),
  });

  const summary = useMemo(() => {
    const total = staffList.length;
    const active = staffList.filter((s) => s.is_active).length;
    const tgLinked = staffList.filter((s) => s.telegram_connected).length;
    const passkeys = staffList.reduce(
      (acc, s) => acc + (s.credentials || []).filter((c) => c.is_active).length,
      0
    );
    return { total, active, tgLinked, passkeys };
  }, [staffList]);

  return (
    <div className="space-y-4">
      {/* Header Halaman Terpisah */}
      <Card className="rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
        <CardHeader className="p-4 pb-3 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-0.5">
              <CardTitle className="text-sm sm:text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--brand-accent-ink)]" />
                <span>Manajemen User &amp; Hak Akses (RBAC)</span>
              </CardTitle>
              <CardDescription className="text-[11px] leading-snug">
                Atur akun pegawai, role akses, PIN, passkey sidik jari, dan koneksi Bot Telegram.
              </CardDescription>
            </div>
            {onOpenConfig && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenConfig}
                className="min-h-[38px] rounded-xl text-xs gap-1.5 self-start sm:self-auto"
              >
                <Settings className="w-3.5 h-3.5" />
                Password Divisi &amp; Config
              </Button>
            )}
          </div>

          {/* Ringkasan KPI User & Keamanan */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
            <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
              <div className="text-[10.5px] text-[var(--ledger-muted)] flex items-center gap-1">
                <Users className="w-3 h-3" /> Total User
              </div>
              <div className="text-base font-bold tabular-nums text-[var(--ledger-ink)] mt-0.5">
                {summary.total}
              </div>
            </div>
            <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
              <div className="text-[10.5px] text-[var(--ledger-muted)] flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3 text-[var(--signal-cleared)]" /> Akun Aktif
              </div>
              <div className="text-base font-bold tabular-nums text-[var(--signal-cleared)] mt-0.5">
                {summary.active}
              </div>
            </div>
            <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
              <div className="text-[10.5px] text-[var(--ledger-muted)] flex items-center gap-1">
                <TelegramIcon className="w-3 h-3 text-sky-600" /> Taut Telegram
              </div>
              <div className="text-base font-bold tabular-nums text-[var(--ledger-ink)] mt-0.5">
                {summary.tgLinked} / {summary.total}
              </div>
            </div>
            <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
              <div className="text-[10.5px] text-[var(--ledger-muted)] flex items-center gap-1">
                <Fingerprint className="w-3 h-3 text-[var(--brand-accent-ink)]" /> Passkey Aktif
              </div>
              <div className="text-base font-bold tabular-nums text-[var(--ledger-ink)] mt-0.5">
                {summary.passkeys}
              </div>
            </div>
          </div>
        </CardHeader>
      </Card>

      {/* Tabs Daftar Akun vs Matriks Hak Akses */}
      <Tabs
        value={activeSubView}
        onValueChange={(v) => setActiveSubView(v as "accounts" | "matrix")}
        className="space-y-3"
      >
        <TabsList className="grid w-full sm:w-[400px] grid-cols-2 h-11 rounded-xl bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] p-1">
          <TabsTrigger value="accounts" className="rounded-lg text-xs font-semibold gap-1.5">
            <Users className="w-3.5 h-3.5" />
            Akun &amp; Perangkat ({summary.total})
          </TabsTrigger>
          <TabsTrigger value="matrix" className="rounded-lg text-xs font-semibold gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" />
            Matriks Akses (7 Role)
          </TabsTrigger>
        </TabsList>

        <TabsContent value="accounts" className="mt-0">
          <StaffManagementSection />
        </TabsContent>

        <TabsContent value="matrix" className="mt-0">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {ROLE_MATRIX.map((r) => (
              <Card
                key={r.role}
                className="rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none"
              >
                <CardContent className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-[var(--ledger-ink)]">{r.title}</h3>
                      <p className="text-[10.5px] text-[var(--ledger-muted)]">
                        {r.authMode}
                      </p>
                    </div>
                    <Badge variant="outline" className="font-mono text-[10.5px] shrink-0">
                      {r.homeRoute}
                    </Badge>
                  </div>

                  <div className="space-y-1 pt-1 border-t border-[color:var(--ledger-hairline)]">
                    <div className="text-[10.5px] font-semibold text-[var(--ledger-muted)]">
                      Modul yang Diizinkan
                    </div>
                    <ul className="text-xs text-[var(--ledger-ink)] space-y-1 list-disc pl-4">
                      {r.allowedModules.map((mod) => (
                        <li key={mod} className="leading-snug">
                          {mod}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-lg bg-[var(--ledger-recessed)] px-2.5 py-1.5 text-[10.5px] leading-snug text-[var(--ledger-muted)]">
                    <strong className="text-[var(--ledger-ink)]">Batasan:</strong> {r.restrictions}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
};
