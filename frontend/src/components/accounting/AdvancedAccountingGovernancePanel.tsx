import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getAccountingPeriodLocks,
  lockAccountingPeriod,
  unlockAccountingPeriod,
  getPrepaidExpenses,
  createPrepaidExpense,
  generatePrepaidAmortization,
  deletePrepaidExpense,
  getInventoryAdjustments,
  createInventoryAdjustment,
  deleteInventoryAdjustment,
  getJournalAdjustments,
  createJournalAdjustment,
  deleteJournalAdjustment,
  getBankAccounts,
  uploadTransferProof,
} from "@/lib/api";
import { formatRupiah, formatDateId } from "@/lib/formatters";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { LedgerStateBlock } from "@/components/common/LedgerPrimitives";
import { toast } from "sonner";
import {
  Lock,
  Unlock,
  CalendarClock,
  Boxes,
  Scale,
  Plus,
  Trash2,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import type { JournalAdjustmentLine } from "@/types";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface AdvancedAccountingGovernancePanelProps {
  currentMonth: number;
  currentYear: number;
  isAdmin?: boolean;
}

export const AdvancedAccountingGovernancePanel: React.FC<AdvancedAccountingGovernancePanelProps> = ({
  currentMonth,
  currentYear,
  isAdmin = true,
}) => {
  const queryClient = useQueryClient();

  const invalidateGovernance = () => {
    queryClient.invalidateQueries({ queryKey: ["accounting-period-locks"] });
    queryClient.invalidateQueries({ queryKey: ["prepaid-expenses"] });
    queryClient.invalidateQueries({ queryKey: ["inventory-adjustments"] });
    queryClient.invalidateQueries({ queryKey: ["journal-adjustments"] });
    queryClient.invalidateQueries({ queryKey: ["accounting-report"] });
    queryClient.invalidateQueries({ queryKey: ["daily-cashflow"] });
    queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
  };

  const { data: accounts = [] } = useQuery({
    queryKey: ["bank-accounts"],
    queryFn: () => getBankAccounts(false),
  });

  const { data: locks = [], isLoading: locksLoading } = useQuery({
    queryKey: ["accounting-period-locks"],
    queryFn: getAccountingPeriodLocks,
  });

  const { data: prepaids = [], isLoading: prepaidsLoading } = useQuery({
    queryKey: ["prepaid-expenses"],
    queryFn: () => getPrepaidExpenses(),
  });

  const { data: opnames = [], isLoading: opnamesLoading } = useQuery({
    queryKey: ["inventory-adjustments"],
    queryFn: () => getInventoryAdjustments(),
  });

  const { data: journals = [], isLoading: journalsLoading } = useQuery({
    queryKey: ["journal-adjustments"],
    queryFn: getJournalAdjustments,
  });

  // 1. Period Lock state
  const [lockNotes, setLockNotes] = useState("");
  const currentPeriodLock = locks.find(
    (l) => l.period_year === currentYear && l.period_month === currentMonth
  );
  const isCurrentLocked = Boolean(currentPeriodLock?.is_locked);

  const lockMutation = useMutation({
    mutationFn: () =>
      isCurrentLocked
        ? unlockAccountingPeriod({
            period_year: currentYear,
            period_month: currentMonth,
            notes: lockNotes.trim() || undefined,
          })
        : lockAccountingPeriod({
            period_year: currentYear,
            period_month: currentMonth,
            notes: lockNotes.trim() || undefined,
          }),
    onSuccess: () => {
      toast.success(
        isCurrentLocked
          ? `Periode ${String(currentMonth).padStart(2, "0")}/${currentYear} dibuka kembali.`
          : `Periode ${String(currentMonth).padStart(2, "0")}/${currentYear} berhasil dikunci.`
      );
      setLockNotes("");
      invalidateGovernance();
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Gagal mengubah status kunci periode."),
  });

  // 2. Prepaid state
  const [pName, setPName] = useState("");
  const [pCat, setPCat] = useState("Sewa");
  const [pPayDate, setPPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [pStartMonth, setPStartMonth] = useState(() => `${currentYear}-${String(currentMonth).padStart(2, "0")}-01`);
  const [pDur, setPDur] = useState("12");
  const [pAmount, setPAmount] = useState("");
  const [pBankId, setPBankId] = useState("");
  const [pProofUrl, setPProofUrl] = useState("");
  const [pProofName, setPProofName] = useState("");
  const [uploading, setUploading] = useState(false);

  const createPrepaidMut = useMutation({
    mutationFn: () => {
      const amt = parseFloat(pAmount);
      if (!pName.trim() || !amt || amt <= 0) throw new Error("Nama kontrak dan nominal wajib diisi.");
      return createPrepaidExpense({
        name: pName.trim(),
        category: pCat,
        payment_date: pPayDate,
        start_month: pStartMonth,
        duration_months: parseInt(pDur, 10) || 12,
        total_amount: amt,
        bank_account_id: pBankId ? Number(pBankId) : accounts[0]?.id || null,
        proof_url: pProofUrl || null,
        proof_name: pProofName || null,
      });
    },
    onSuccess: () => {
      toast.success("Beban dibayar dimuka berhasil disimpan.");
      setPName("");
      setPAmount("");
      setPProofUrl("");
      setPProofName("");
      invalidateGovernance();
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal menyimpan prepaid."),
  });

  const amortizeMut = useMutation({
    mutationFn: () => generatePrepaidAmortization(currentYear, currentMonth),
    onSuccess: (res) => {
      toast.success(
        res.generated_count > 0
          ? `${res.generated_count} jadwal amortisasi bulan ${currentMonth}/${currentYear} berhasil dijalankan.`
          : "Seluruh kontrak bulan ini sudah teramortisasi (idempoten)."
      );
      invalidateGovernance();
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Gagal menjalankan amortisasi."),
  });

  // 3. Stock Opname / Waste state
  const [oDate, setODate] = useState(() => new Date().toISOString().slice(0, 10));
  const [oType, setOType] = useState<"stock_opname" | "waste_spoilage">("stock_opname");
  const [oItem, setOItem] = useState("Stok Bahan Baku");
  const [oAmount, setOAmount] = useState("");
  const [oNotes, setONotes] = useState("");

  const createOpnameMut = useMutation({
    mutationFn: () => {
      const amt = parseFloat(oAmount);
      if (isNaN(amt) || amt < 0) throw new Error("Nominal nilai harus valid.");
      return createInventoryAdjustment({
        opname_date: oDate,
        adjustment_type: oType,
        item_name: oItem.trim() || "Stok Bahan Baku",
        amount: amt,
        notes: oNotes.trim() || null,
      });
    },
    onSuccess: () => {
      toast.success("Catatan opname/waste tersimpan.");
      setOAmount("");
      setONotes("");
      invalidateGovernance();
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal menyimpan opname."),
  });

  // 4. Journal Adjustment state
  const [jDate, setJDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [jDesc, setJDesc] = useState("");
  const [jLines, setJLines] = useState<JournalAdjustmentLine[]>([
    { account_code: "6-1000", account_name: "Beban Koreksi", account_group: "OPEX", debit: 0, credit: 0 },
    { account_code: "1-1120", account_name: "Bank Operasional", account_group: "ASET", debit: 0, credit: 0 },
  ]);

  const sumDebit = jLines.reduce((acc, l) => acc + (Number(l.debit) || 0), 0);
  const sumCredit = jLines.reduce((acc, l) => acc + (Number(l.credit) || 0), 0);
  const isJournalBalanced = sumDebit > 0 && Math.abs(sumDebit - sumCredit) <= 0.01;

  const createJournalMut = useMutation({
    mutationFn: () => {
      if (!jDesc.trim()) throw new Error("Deskripsi jurnal wajib diisi.");
      if (!isJournalBalanced) throw new Error("Total Debit harus sama dengan Total Kredit.");
      return createJournalAdjustment({
        journal_date: jDate,
        description: jDesc.trim(),
        lines: jLines.map((l) => ({
          ...l,
          debit: Number(l.debit) || 0,
          credit: Number(l.credit) || 0,
        })),
      });
    },
    onSuccess: () => {
      toast.success("Jurnal penyesuaian diposting.");
      setJDesc("");
      setJLines([
        { account_code: "6-1000", account_name: "Beban Koreksi", account_group: "OPEX", debit: 0, credit: 0 },
        { account_code: "1-1120", account_name: "Bank Operasional", account_group: "ASET", debit: 0, credit: 0 },
      ]);
      invalidateGovernance();
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal memposting jurnal."),
  });

  return (
    <div className="space-y-4">
      {/* 1. TUTUP BUKU / PERIOD LOCK */}
      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
              {isCurrentLocked ? <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400" /> : <Unlock className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />}
              <span>Tutup Buku Periode {String(currentMonth).padStart(2, "0")}/{currentYear}</span>
            </h3>
            <p className="text-xs text-[var(--ledger-muted)] mt-0.5">
              {isCurrentLocked
                ? "Periode ini sedang dikunci. Pengeluaran, kasbon, transfer, maupun penjualan pada bulan ini tidak dapat diubah kecuali dibuka kembali oleh Admin."
                : "Periode ini masih terbuka untuk pencatatan dan perubahan transaksi."}
            </p>
          </div>
          {isAdmin && (
            <div className="flex items-center gap-2 flex-wrap">
              <Input
                value={lockNotes}
                onChange={(e) => setLockNotes(e.target.value)}
                placeholder="Catatan tutup buku..."
                className="h-9 text-xs w-48"
              />
              <Button
                type="button"
                size="sm"
                variant={isCurrentLocked ? "outline" : "default"}
                disabled={lockMutation.isPending || locksLoading}
                onClick={() => lockMutation.mutate()}
                className="min-h-[38px] text-xs font-semibold gap-1.5"
              >
                {isCurrentLocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                <span>{isCurrentLocked ? "Buka Kunci Periode" : "Kunci Periode"}</span>
              </Button>
            </div>
          )}
        </div>
        {locks.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-2 border-t border-[color:var(--ledger-hairline)]">
            {locks.map((lk) => (
              <Badge
                key={lk.id}
                variant="outline"
                className={
                  lk.is_locked
                    ? "bg-amber-50 text-amber-800 border-amber-300 text-[11px]"
                    : "bg-slate-50 text-slate-600 border-slate-200 text-[11px]"
                }
              >
                {lk.period_label}: {lk.is_locked ? "Terkunci" : "Dibuka"}
              </Badge>
            ))}
          </div>
        )}
      </div>

      {/* 2. BEBAN DIBAYAR DIMUKA (PREPAID) & AMORTISASI */}
      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Beban Dibayar Dimuka (Prepaid 1-1400) &amp; Amortisasi</span>
            </h3>
            <p className="text-xs text-[var(--ledger-muted)]">
              Catat sewa ruko/asuransi tahunan sebagai aset lancar dan distribusikan bebannya tiap bulan.
            </p>
          </div>
          {isAdmin && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={amortizeMut.isPending}
              onClick={() => amortizeMut.mutate()}
              className="min-h-[38px] text-xs font-semibold"
            >
              {amortizeMut.isPending ? "Memproses..." : `Jalankan Amortisasi ${String(currentMonth).padStart(2, "0")}/${currentYear}`}
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 pt-2 border-t border-[color:var(--ledger-hairline)]">
          <div className="sm:col-span-2">
            <Label>Nama Kontrak / Sewa</Label>
            <Input value={pName} onChange={(e) => setPName(e.target.value)} placeholder="Sewa Ruko 2026-2027" className="mt-1 h-9 text-xs" />
          </div>
          <div>
            <Label>Kategori</Label>
            <select value={pCat} onChange={(e) => setPCat(e.target.value)} className="w-full mt-1 h-9 rounded-lg border border-input bg-background px-2 text-xs">
              <option value="Sewa">Sewa</option>
              <option value="Asuransi">Asuransi</option>
              <option value="Software">Software</option>
              <option value="Lainnya">Lainnya</option>
            </select>
          </div>
          <div>
            <Label>Tgl Bayar</Label>
            <Input type="date" value={pPayDate} onChange={(e) => setPPayDate(e.target.value)} className="mt-1 h-9 text-xs" />
          </div>
          <div>
            <Label>Bulan Mulai</Label>
            <Input type="date" value={pStartMonth} onChange={(e) => setPStartMonth(e.target.value)} className="mt-1 h-9 text-xs" />
          </div>
          <div>
            <Label>Durasi (Bln)</Label>
            <Input type="number" min="1" value={pDur} onChange={(e) => setPDur(e.target.value)} className="mt-1 h-9 text-xs" />
          </div>
          <div className="sm:col-span-2">
            <Label>Nominal Total (Rp)</Label>
            <Input type="number" value={pAmount} onChange={(e) => setPAmount(e.target.value)} placeholder="60000000" className="mt-1 h-9 text-xs" />
          </div>
          <div className="sm:col-span-2">
            <Label>Rekening Sumber</Label>
            <select value={pBankId} onChange={(e) => setPBankId(e.target.value)} className="w-full mt-1 h-9 rounded-lg border border-input bg-background px-2 text-xs">
              {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
            </select>
          </div>
          <div className="flex items-end">
            <label className="w-full h-9 px-2.5 rounded-lg border border-dashed flex items-center gap-1.5 cursor-pointer text-[11px] truncate">
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{uploading ? "Upload..." : pProofName || "Bukti (10MB)"}</span>
              <input
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (f.size > MAX_UPLOAD_BYTES) {
                    toast.error("Maksimal ukuran file 10 MB.");
                    return;
                  }
                  setUploading(true);
                  try {
                    const info = await uploadTransferProof(f);
                    setPProofUrl(info.url);
                    setPProofName(info.filename);
                  } finally {
                    setUploading(false);
                  }
                }}
              />
            </label>
          </div>
          <div className="flex items-end">
            <Button type="button" size="sm" disabled={createPrepaidMut.isPending} onClick={() => createPrepaidMut.mutate()} className="w-full h-9 text-xs font-semibold gap-1">
              <Plus className="w-3.5 h-3.5" />
              <span>Simpan Prepaid</span>
            </Button>
          </div>
        </div>

        {prepaidsLoading ? (
          <div className="py-4 text-center text-[var(--ledger-muted)]"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Memuat prepaid...</div>
        ) : prepaids.length === 0 ? (
          <LedgerStateBlock variant="empty" title="Belum ada kontrak Prepaid" description="Tambahkan sewa tahunan atau langganan di form atas." />
        ) : (
          <div className="divide-y divide-[color:var(--ledger-hairline)] pt-1">
            {prepaids.map((pr) => (
              <div key={pr.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="font-bold text-[var(--ledger-ink)]">{pr.name}</span>{" "}
                  <Badge variant="outline" className="text-[10px]">{pr.category} • {pr.duration_months} bln</Badge>
                  <div className="text-[11px] text-[var(--ledger-muted)]">
                    Bayar {formatDateId(pr.payment_date)} • Mulai {formatDateId(pr.start_month)} • Estimasi {formatRupiah(pr.monthly_estimate)}/bln
                  </div>
                </div>
                <div className="flex items-center gap-3 tabular-nums">
                  <div className="text-right">
                    <div className="font-bold">{formatRupiah(pr.total_amount)}</div>
                    <div className="text-[11px] text-[var(--ledger-muted)]">
                      Sisa Aset: <strong className="text-[var(--ledger-ink)]">{formatRupiah(pr.remaining_unamortized)}</strong>
                    </div>
                  </div>
                  {isAdmin && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        if (window.confirm(`Hapus kontrak prepaid "${pr.name}"?`)) {
                          deletePrepaidExpense(pr.id).then(() => {
                            toast.success("Prepaid dihapus.");
                            invalidateGovernance();
                          });
                        }
                      }}
                      className="h-8 px-2 text-rose-700 dark:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. STOCK OPNAME & WASTE */}
      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3 text-xs">
        <div>
          <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
            <Boxes className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>Stock Opname Akhir &amp; Bahan Kedaluwarsa (Waste 1-1300 / 5-1900)</span>
          </h3>
          <p className="text-xs text-[var(--ledger-muted)]">
            Mengoreksi HPP Aktual dengan nilai stok fisik bahan tersisa pada akhir periode.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 pt-2 border-t border-[color:var(--ledger-hairline)]">
          <div>
            <Label>Tanggal Opname</Label>
            <Input type="date" value={oDate} onChange={(e) => setODate(e.target.value)} className="mt-1 h-9 text-xs" />
          </div>
          <div>
            <Label>Jenis</Label>
            <select value={oType} onChange={(e) => setOType(e.target.value as any)} className="w-full mt-1 h-9 rounded-lg border border-input bg-background px-2 text-xs">
              <option value="stock_opname">Nilai Stok Fisik Akhir</option>
              <option value="waste_spoilage">Bahan Rusak / Waste</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <Label>Item / Deskripsi</Label>
            <Input value={oItem} onChange={(e) => setOItem(e.target.value)} className="mt-1 h-9 text-xs" />
          </div>
          <div>
            <Label>Nilai Total (Rp)</Label>
            <Input type="number" value={oAmount} onChange={(e) => setOAmount(e.target.value)} placeholder="500000" className="mt-1 h-9 text-xs" />
          </div>
          <div className="flex items-end">
            <Button type="button" size="sm" disabled={createOpnameMut.isPending} onClick={() => createOpnameMut.mutate()} className="w-full h-9 text-xs font-semibold gap-1">
              <Plus className="w-3.5 h-3.5" />
              <span>Simpan</span>
            </Button>
          </div>
        </div>
        {opnamesLoading ? null : opnames.length > 0 && (
          <div className="divide-y divide-[color:var(--ledger-hairline)]">
            {opnames.slice(0, 10).map((op) => (
              <div key={op.id} className="py-2 flex items-center justify-between gap-2">
                <div>
                  <Badge variant="outline" className="text-[10px] mr-1.5">
                    {op.adjustment_type === "stock_opname" ? "Stock Opname" : "Waste"}
                  </Badge>
                  <span className="font-semibold">{op.item_name}</span> • {formatDateId(op.opname_date)}
                </div>
                <div className="flex items-center gap-2 tabular-nums">
                  <span className="font-bold">{formatRupiah(op.amount)}</span>
                  {isAdmin && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => deleteInventoryAdjustment(op.id).then(() => { toast.success("Dihapus."); invalidateGovernance(); })}
                      className="h-7 px-2 text-rose-700 dark:text-rose-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. JURNAL PENYESUAIAN MANUAL */}
      {isAdmin && (
        <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3 text-xs">
          <div>
            <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
              <Scale className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Jurnal Penyesuaian Manual (Debit = Kredit)</span>
            </h3>
            <p className="text-xs text-[var(--ledger-muted)]">
              Koreksi akuntansi seimbang untuk penyesuaian saldo akhir, reklasifikasi akun, atau koreksi antar periode.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[color:var(--ledger-hairline)]">
            <div>
              <Label>Tanggal Jurnal</Label>
              <Input type="date" value={jDate} onChange={(e) => setJDate(e.target.value)} className="mt-1 h-9 text-xs" />
            </div>
            <div className="sm:col-span-2">
              <Label>Deskripsi Jurnal</Label>
              <Input value={jDesc} onChange={(e) => setJDesc(e.target.value)} placeholder="Contoh: Reklasifikasi biaya listrik ke operasional" className="mt-1 h-9 text-xs" />
            </div>
          </div>

          <div className="space-y-2">
            {jLines.map((ln, idx) => (
              <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <select
                  value={ln.account_group}
                  onChange={(e) => {
                    const copy = [...jLines];
                    copy[idx] = { ...ln, account_group: e.target.value as any };
                    setJLines(copy);
                  }}
                  className="sm:col-span-2 h-9 rounded-lg border border-input bg-background px-2 text-xs"
                >
                  <option value="ASET">ASET</option>
                  <option value="KEWAJIBAN">KEWAJIBAN</option>
                  <option value="EKUITAS">EKUITAS</option>
                  <option value="PENDAPATAN">PENDAPATAN</option>
                  <option value="HPP">HPP</option>
                  <option value="OPEX">OPEX</option>
                  <option value="NON_OP">NON_OP</option>
                </select>
                <Input
                  value={ln.account_code}
                  onChange={(e) => {
                    const copy = [...jLines];
                    copy[idx] = { ...ln, account_code: e.target.value };
                    setJLines(copy);
                  }}
                  placeholder="Kode"
                  className="sm:col-span-2 h-9 text-xs"
                />
                <Input
                  value={ln.account_name}
                  onChange={(e) => {
                    const copy = [...jLines];
                    copy[idx] = { ...ln, account_name: e.target.value };
                    setJLines(copy);
                  }}
                  placeholder="Nama Akun"
                  className="sm:col-span-3 h-9 text-xs"
                />
                <Input
                  type="number"
                  value={ln.debit || ""}
                  onChange={(e) => {
                    const copy = [...jLines];
                    copy[idx] = { ...ln, debit: parseFloat(e.target.value) || 0, credit: 0 };
                    setJLines(copy);
                  }}
                  placeholder="Debit (Rp)"
                  className="sm:col-span-2 h-9 text-xs"
                />
                <Input
                  type="number"
                  value={ln.credit || ""}
                  onChange={(e) => {
                    const copy = [...jLines];
                    copy[idx] = { ...ln, credit: parseFloat(e.target.value) || 0, debit: 0 };
                    setJLines(copy);
                  }}
                  placeholder="Kredit (Rp)"
                  className="sm:col-span-2 h-9 text-xs"
                />
                {jLines.length > 2 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setJLines(jLines.filter((_, i) => i !== idx))}
                    className="sm:col-span-1 h-9 px-2 text-rose-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setJLines([
                    ...jLines,
                    { account_code: "1-9900", account_name: "Akun Koreksi", account_group: "ASET", debit: 0, credit: 0 },
                  ])
                }
                className="h-8 text-xs gap-1"
              >
                <Plus className="w-3 h-3" /> Baris
              </Button>
              <span className="tabular-nums text-[var(--ledger-muted)]">
                Debit: <strong>{formatRupiah(sumDebit)}</strong> | Kredit: <strong>{formatRupiah(sumCredit)}</strong>
              </span>
              {isJournalBalanced ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Seimbang
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-semibold">
                  <AlertTriangle className="w-3.5 h-3.5" /> Belum Seimbang
                </span>
              )}
            </div>
            <Button
              type="button"
              size="sm"
              disabled={!isJournalBalanced || createJournalMut.isPending}
              onClick={() => createJournalMut.mutate()}
              className="h-9 text-xs font-semibold"
            >
              Posting Jurnal
            </Button>
          </div>

          {!journalsLoading && journals.length > 0 && (
            <div className="divide-y divide-[color:var(--ledger-hairline)] pt-2">
              {journals.map((jr) => (
                <div key={jr.id} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono-ledger font-bold text-blue-700 dark:text-blue-400 mr-2">{jr.journal_no}</span>
                    <span className="font-semibold">{jr.description}</span> • {formatDateId(jr.journal_date)}
                  </div>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="font-bold">{formatRupiah(jr.total_debit)}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => deleteJournalAdjustment(jr.id).then(() => { toast.success("Jurnal dihapus."); invalidateGovernance(); })}
                      className="h-7 px-2 text-rose-700 dark:text-rose-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
