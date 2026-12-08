import React, { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getAccountingEntries,
  createAccountingEntry,
  updateAccountingEntry,
  deleteAccountingEntry,
  getLoans,
  createLoan,
  addLoanInstallment,
  deleteLoanInstallment,
  deleteLoan,
  getEmployeeLoans,
  createEmployeeLoan,
  addEmployeeLoanPayment,
  deleteEmployeeLoanPayment,
  deleteEmployeeLoan,
  uploadTransferProof,
} from "@/lib/api";
import { formatRupiah, formatDateId } from "@/lib/formatters";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { LedgerStateBlock, LedgerStatusTabs } from "@/components/common/LedgerPrimitives";
import { TransferProofPreviewDialog } from "@/components/talangan/ReimburseSettleModal";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { toast } from "sonner";
import {
  Plus,
  Trash2,
  Pencil,
  Landmark,
  FileImage,
  Upload,
  Loader2,
  Wallet,
  HandCoins,
  Banknote,
  History,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import type {
  BankAccount,
  AccountingEntry,
  AccountingEntryType,
  LoanFacility,
  EmployeeLoan,
} from "@/types";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const ENTRY_TYPE_OPTIONS: Array<{
  value: AccountingEntryType;
  label: string;
  directionHint: "in" | "out" | "both" | "none";
  adminOnly?: boolean;
}> = [
  { value: "modal_setor", label: "Setor Modal Pemilik (+Kas, +Ekuitas)", directionHint: "in", adminOnly: true },
  { value: "prive", label: "Prive / Penarikan Pemilik (-Kas, -Ekuitas)", directionHint: "out", adminOnly: true },
  { value: "pendapatan_lain", label: "Pendapatan Non-Op (+Kas, +Laba)", directionHint: "in" },
  { value: "beban_lain", label: "Beban Non-Op / Denda (-Kas, -Laba)", directionHint: "out" },
  { value: "cash_over_short", label: "Selisih Kasir (Cash Over/Short)", directionHint: "both" },
  { value: "security_deposit", label: "Uang Jaminan / Deposit Disetor (-Kas)", directionHint: "out" },
  { value: "deposit_refund", label: "Pengembalian Uang Jaminan (+Kas)", directionHint: "in" },
  { value: "tax_accrual", label: "Catat Pajak Terutang (Non-Kas)", directionHint: "none", adminOnly: true },
  { value: "tax_payment", label: "Setor / Bayar Pajak (-Kas)", directionHint: "out", adminOnly: true },
  { value: "purchase_return", label: "Retur Pembelian ke Supplier (+Kas, -HPP)", directionHint: "in" },
];

export interface AdvancedTransactionsPanelProps {
  accounts: BankAccount[];
  isAdmin: boolean;
  defaultActorName?: string;
  onOpenActivityLog?: () => void;
}

export const AdvancedTransactionsPanel: React.FC<AdvancedTransactionsPanelProps> = ({
  accounts,
  isAdmin,
  defaultActorName = "Admin",
  onOpenActivityLog,
}) => {
  const queryClient = useQueryClient();
  const [subTab, setSubTab] = useState<"entries" | "loans" | "kasbon">("entries");
  const [entryFilter, setEntryFilter] = useState<string>("ALL");
  const [previewProof, setPreviewProof] = useState<{
    url: string;
    name?: string | null;
    title?: string;
  } | null>(null);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["accounting-entries"] });
    queryClient.invalidateQueries({ queryKey: ["loans"] });
    queryClient.invalidateQueries({ queryKey: ["employee-loans"] });
    queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
    queryClient.invalidateQueries({ queryKey: ["daily-cashflow"] });
    queryClient.invalidateQueries({ queryKey: ["accounting-report"] });
  };

  // Queries
  const {
    data: entries = [],
    isLoading: entriesLoading,
    isError: entriesError,
    refetch: refetchEntries,
  } = useQuery({
    queryKey: ["accounting-entries", entryFilter],
    queryFn: () => getAccountingEntries({ entry_type: entryFilter }),
  });

  const {
    data: loans = [],
    isLoading: loansLoading,
    isError: loansError,
    refetch: refetchLoans,
  } = useQuery({
    queryKey: ["loans"],
    queryFn: () => getLoans(),
  });

  const {
    data: employeeLoans = [],
    isLoading: kasbonLoading,
    isError: kasbonError,
    refetch: refetchKasbon,
  } = useQuery({
    queryKey: ["employee-loans"],
    queryFn: () => getEmployeeLoans(),
  });

  // ── 1. Accounting Entry Modal State ─────────────────────────
  const [entryModalOpen, setEntryModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<AccountingEntry | null>(null);
  const [eType, setEType] = useState<AccountingEntryType>(isAdmin ? "modal_setor" : "pendapatan_lain");
  const [eDirection, setEDirection] = useState<"in" | "out" | "none">("in");
  const [eDate, setEDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [eBankId, setEBankId] = useState<string>("");
  const [eAmount, setEAmount] = useState<string>("");
  const [eCounterparty, setECounterparty] = useState<string>("");
  const [eRef, setERef] = useState<string>("");
  const [eBy, setEBy] = useState<string>(defaultActorName);
  const [eNotes, setENotes] = useState<string>("");
  const [eProofUrl, setEProofUrl] = useState<string>("");
  const [eProofName, setEProofName] = useState<string>("");
  const [isUploadingProof, setIsUploadingProof] = useState(false);

  const openNewEntry = () => {
    setEditingEntry(null);
    const defaultType: AccountingEntryType = isAdmin ? "modal_setor" : "pendapatan_lain";
    setEType(defaultType);
    setEDirection("in");
    setEDate(new Date().toISOString().slice(0, 10));
    setEBankId(accounts.find((a) => a.is_default)?.id ? String(accounts.find((a) => a.is_default)?.id) : accounts[0]?.id ? String(accounts[0].id) : "");
    setEAmount("");
    setECounterparty("");
    setERef("");
    setEBy(defaultActorName);
    setENotes("");
    setEProofUrl("");
    setEProofName("");
    setEntryModalOpen(true);
  };

  const openEditEntry = (row: AccountingEntry) => {
    setEditingEntry(row);
    setEType(row.entry_type);
    setEDirection(row.direction);
    setEDate(row.entry_date);
    setEBankId(row.bank_account_id ? String(row.bank_account_id) : "");
    setEAmount(String(row.amount));
    setECounterparty(row.counterparty || "");
    setERef(row.reference_no || "");
    setEBy(row.performed_by || defaultActorName);
    setENotes(row.notes || "");
    setEProofUrl(row.proof_url || "");
    setEProofName(row.proof_name || "");
    setEntryModalOpen(true);
  };

  const handleEntryTypeChange = (nextType: AccountingEntryType) => {
    setEType(nextType);
    const meta = ENTRY_TYPE_OPTIONS.find((o) => o.value === nextType);
    if (meta) {
      if (meta.directionHint === "both") setEDirection("out");
      else setEDirection(meta.directionHint);
    }
  };

  const saveEntryMutation = useMutation({
    mutationFn: async () => {
      const numAmt = parseFloat(eAmount);
      if (!numAmt || numAmt <= 0) throw new Error("Nominal harus lebih dari 0.");
      const payload: Record<string, any> = {
        entry_type: eType,
        direction: eDirection,
        entry_date: eDate,
        bank_account_id: eDirection === "none" ? null : eBankId ? Number(eBankId) : null,
        amount: numAmt,
        counterparty: eCounterparty.trim() || null,
        reference_no: eRef.trim() || null,
        performed_by: eBy.trim() || null,
        proof_url: eProofUrl.trim() || null,
        proof_name: eProofName.trim() || null,
        notes: eNotes.trim() || null,
      };
      if (editingEntry) return updateAccountingEntry(editingEntry.id, payload);
      return createAccountingEntry(payload);
    },
    onSuccess: () => {
      toast.success(editingEntry ? "Transaksi akuntansi diperbarui." : "Transaksi akuntansi disimpan.");
      invalidateAll();
      setEntryModalOpen(false);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || err?.message || "Gagal menyimpan transaksi.");
    },
  });

  const deleteEntryMutation = useMutation({
    mutationFn: deleteAccountingEntry,
    onSuccess: () => {
      toast.success("Transaksi dihapus.");
      invalidateAll();
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || "Gagal menghapus transaksi."),
  });

  // ── 2. Loan Facility & Installment Modals ───────────────────
  const [loanModalOpen, setLoanModalOpen] = useState(false);
  const [lName, setLName] = useState("");
  const [lLender, setLLender] = useState("");
  const [lType, setLType] = useState<"bank_loan" | "leasing" | "other_loan">("bank_loan");
  const [lDate, setLDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lPrincipal, setLPrincipal] = useState("");
  const [lRate, setLRate] = useState("0");
  const [lTenor, setLTenor] = useState("12");
  const [lBankId, setLBankId] = useState("");
  const [lRef, setLRef] = useState("");
  const [lNotes, setLNotes] = useState("");

  const [instLoan, setInstLoan] = useState<LoanFacility | null>(null);
  const [instDate, setInstDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [instPrincipal, setInstPrincipal] = useState("");
  const [instInterest, setInstInterest] = useState("0");
  const [instAdminFee, setInstAdminFee] = useState("0");
  const [instBankId, setInstBankId] = useState("");
  const [instRef, setInstRef] = useState("");
  const [instProofUrl, setInstProofUrl] = useState("");
  const [instProofName, setInstProofName] = useState("");

  const createLoanMutation = useMutation({
    mutationFn: () => {
      const p = parseFloat(lPrincipal);
      if (!lName.trim() || !lLender.trim() || !p || p <= 0) {
        throw new Error("Nama pinjaman, pemberi pinjaman, dan pokok wajib diisi.");
      }
      return createLoan({
        loan_name: lName.trim(),
        lender_name: lLender.trim(),
        loan_type: lType,
        disbursement_date: lDate,
        principal_amount: p,
        interest_rate_pct: parseFloat(lRate) || 0,
        tenor_months: parseInt(lTenor, 10) || 12,
        bank_account_id: lBankId ? Number(lBankId) : null,
        reference_no: lRef.trim() || null,
        disbursed_by: defaultActorName,
        notes: lNotes.trim() || null,
      });
    },
    onSuccess: () => {
      toast.success("Fasilitas pinjaman berhasil dicatat.");
      invalidateAll();
      setLoanModalOpen(false);
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal mencatat pinjaman."),
  });

  const addInstallmentMutation = useMutation({
    mutationFn: () => {
      if (!instLoan) throw new Error("Pinjaman tidak dipilih.");
      const p = parseFloat(instPrincipal);
      if (!p || p <= 0) throw new Error("Nominal pokok cicilan harus > 0.");
      return addLoanInstallment(instLoan.id, {
        payment_date: instDate,
        principal_amount: p,
        interest_amount: parseFloat(instInterest) || 0,
        admin_fee: parseFloat(instAdminFee) || 0,
        bank_account_id: instBankId ? Number(instBankId) : null,
        reference_no: instRef.trim() || null,
        proof_url: instProofUrl.trim() || null,
        proof_name: instProofName.trim() || null,
        paid_by: defaultActorName,
      });
    },
    onSuccess: () => {
      toast.success("Cicilan pinjaman berhasil dicatat.");
      invalidateAll();
      setInstLoan(null);
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal mencatat cicilan."),
  });

  // ── 3. Kasbon Karyawan Modals ───────────────────────────────
  const [kasbonModalOpen, setKasbonModalOpen] = useState(false);
  const [kEmp, setKEmp] = useState("");
  const [kDate, setKDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [kDueDate, setKDueDate] = useState("");
  const [kAmount, setKAmount] = useState("");
  const [kBankId, setKBankId] = useState("");
  const [kRef, setKRef] = useState("");
  const [kNotes, setKNotes] = useState("");

  const [payingKasbon, setPayingKasbon] = useState<EmployeeLoan | null>(null);
  const [kpDate, setKpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [kpAmount, setKpAmount] = useState("");
  const [kpMethod, setKpMethod] = useState<"cash_transfer" | "payroll_deduction">("cash_transfer");
  const [kpBankId, setKpBankId] = useState("");
  const [kpRef, setKpRef] = useState("");
  const [kpProofUrl, setKpProofUrl] = useState("");
  const [kpProofName, setKpProofName] = useState("");

  const [initEntrySnap, setInitEntrySnap] = useState<string | null>(null);
  const [initLoanSnap, setInitLoanSnap] = useState<string | null>(null);
  const [initInstSnap, setInitInstSnap] = useState<string | null>(null);
  const [initKasbonSnap, setInitKasbonSnap] = useState<string | null>(null);
  const [initKpSnap, setInitKpSnap] = useState<string | null>(null);

  const curEntrySnap = JSON.stringify({
    eType,
    eDirection,
    eDate,
    eBankId,
    eAmount,
    eCounterparty,
    eRef,
    eBy,
    eNotes,
    eProofUrl,
  });
  const curLoanSnap = JSON.stringify({
    lName,
    lLender,
    lType,
    lDate,
    lPrincipal,
    lRate,
    lTenor,
    lBankId,
    lRef,
    lNotes,
  });
  const curInstSnap = JSON.stringify({
    instDate,
    instPrincipal,
    instInterest,
    instAdminFee,
    instBankId,
    instRef,
    instProofUrl,
  });
  const curKasbonSnap = JSON.stringify({
    kEmp,
    kDate,
    kDueDate,
    kAmount,
    kBankId,
    kRef,
    kNotes,
  });
  const curKpSnap = JSON.stringify({
    kpDate,
    kpAmount,
    kpMethod,
    kpBankId,
    kpRef,
    kpProofUrl,
  });

  useEffect(() => {
    if (!entryModalOpen) { setInitEntrySnap(null); return; }
    const t = window.setTimeout(() => setInitEntrySnap((p) => p ?? curEntrySnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryModalOpen, editingEntry]);

  useEffect(() => {
    if (!loanModalOpen) { setInitLoanSnap(null); return; }
    const t = window.setTimeout(() => setInitLoanSnap((p) => p ?? curLoanSnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanModalOpen]);

  useEffect(() => {
    if (!instLoan) { setInitInstSnap(null); return; }
    const t = window.setTimeout(() => setInitInstSnap((p) => p ?? curInstSnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instLoan]);

  useEffect(() => {
    if (!kasbonModalOpen) { setInitKasbonSnap(null); return; }
    const t = window.setTimeout(() => setInitKasbonSnap((p) => p ?? curKasbonSnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kasbonModalOpen]);

  useEffect(() => {
    if (!payingKasbon) { setInitKpSnap(null); return; }
    const t = window.setTimeout(() => setInitKpSnap((p) => p ?? curKpSnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payingKasbon]);

  const entryCloseGuard = useDirtyCloseConfirm(
    Boolean(entryModalOpen && initEntrySnap !== null && curEntrySnap !== initEntrySnap),
    () => setEntryModalOpen(false)
  );
  const loanCloseGuard = useDirtyCloseConfirm(
    Boolean(loanModalOpen && initLoanSnap !== null && curLoanSnap !== initLoanSnap),
    () => setLoanModalOpen(false)
  );
  const instCloseGuard = useDirtyCloseConfirm(
    Boolean(instLoan && initInstSnap !== null && curInstSnap !== initInstSnap),
    () => setInstLoan(null)
  );
  const kasbonCloseGuard = useDirtyCloseConfirm(
    Boolean(kasbonModalOpen && initKasbonSnap !== null && curKasbonSnap !== initKasbonSnap),
    () => setKasbonModalOpen(false)
  );
  const kpCloseGuard = useDirtyCloseConfirm(
    Boolean(payingKasbon && initKpSnap !== null && curKpSnap !== initKpSnap),
    () => setPayingKasbon(null)
  );

  const createKasbonMutation = useMutation({
    mutationFn: () => {
      const a = parseFloat(kAmount);
      if (!kEmp.trim() || !a || a <= 0) throw new Error("Nama karyawan dan nominal kasbon wajib diisi.");
      return createEmployeeLoan({
        employee_name: kEmp.trim(),
        loan_date: kDate,
        due_date: kDueDate || null,
        amount: a,
        bank_account_id: kBankId ? Number(kBankId) : null,
        reference_no: kRef.trim() || null,
        disbursed_by: defaultActorName,
        notes: kNotes.trim() || null,
      });
    },
    onSuccess: () => {
      toast.success("Kasbon karyawan berhasil dicatat.");
      invalidateAll();
      setKasbonModalOpen(false);
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal mencatat kasbon."),
  });

  const payKasbonMutation = useMutation({
    mutationFn: () => {
      if (!payingKasbon) throw new Error("Kasbon tidak dipilih.");
      const a = parseFloat(kpAmount);
      if (!a || a <= 0) throw new Error("Nominal pelunasan harus > 0.");
      return addEmployeeLoanPayment(payingKasbon.id, {
        payment_date: kpDate,
        amount: a,
        payment_method: kpMethod,
        bank_account_id: kpMethod === "cash_transfer" && kpBankId ? Number(kpBankId) : null,
        reference_no: kpRef.trim() || null,
        proof_url: kpProofUrl.trim() || null,
        proof_name: kpProofName.trim() || null,
        received_by: defaultActorName,
      });
    },
    onSuccess: () => {
      toast.success("Pelunasan kasbon berhasil dicatat.");
      invalidateAll();
      setPayingKasbon(null);
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal mencatat pelunasan."),
  });

  const handleUploadFile = async (
    file: File,
    onDone: (url: string, name: string) => void
  ) => {
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error("Ukuran file bukti transfer maksimal 10 MB.");
      return;
    }
    setIsUploadingProof(true);
    try {
      const info = await uploadTransferProof(file);
      onDone(info.url, info.filename);
      toast.success("Bukti berhasil diunggah.");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Gagal mengunggah bukti.");
    } finally {
      setIsUploadingProof(false);
    }
  };

  const activeLoanCount = loans.filter((l) => l.status === "active").length;
  const activeKasbonCount = employeeLoans.filter((k) => k.status !== "paid").length;

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
            <Landmark className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span>Transaksi Akuntansi Lanjutan</span>
          </h2>
          <p className="text-xs text-[var(--ledger-muted)] mt-0.5">
            Kelola Modal &amp; Prive Pemilik, Non-Operasional, Pajak, Selisih Kasir, Pinjaman Usaha, dan Kasbon Karyawan secara tersinkron dengan Cashflow &amp; Neraca.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {onOpenActivityLog && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenActivityLog}
              className="min-h-[40px] px-3 text-xs gap-1.5 border-[color:var(--ledger-hairline)]"
            >
              <History className="w-3.5 h-3.5" />
              <span>Log Audit</span>
            </Button>
          )}
          {subTab === "entries" && (
            <Button
              type="button"
              size="sm"
              onClick={openNewEntry}
              className="min-h-[40px] px-3.5 text-xs font-semibold gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Catat Transaksi</span>
            </Button>
          )}
          {subTab === "loans" && isAdmin && (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setLName("");
                setLLender("");
                setLPrincipal("");
                setLBankId(accounts[0]?.id ? String(accounts[0].id) : "");
                setLoanModalOpen(true);
              }}
              className="min-h-[40px] px-3.5 text-xs font-semibold gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Pinjaman</span>
            </Button>
          )}
          {subTab === "kasbon" && (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setKEmp("");
                setKAmount("");
                setKBankId(accounts[0]?.id ? String(accounts[0].id) : "");
                setKasbonModalOpen(true);
              }}
              className="min-h-[40px] px-3.5 text-xs font-semibold gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Catat Kasbon</span>
            </Button>
          )}
        </div>
      </div>

      {/* Sub-Tabs */}
      <LedgerStatusTabs
        tabs={[
          { value: "entries", label: "Modal, Prive & Non-Op", count: entries.length },
          { value: "loans", label: "Pinjaman & Cicilan", count: activeLoanCount },
          { value: "kasbon", label: "Kasbon Karyawan", count: activeKasbonCount },
        ]}
        value={subTab}
        onChange={(v) => setSubTab(v as "entries" | "loans" | "kasbon")}
        layoutId="advanced-tx-subtabs"
        ariaLabel="Sub-modul transaksi akuntansi lanjutan"
      />

      {/* PANEL 1: ACCOUNTING ENTRIES */}
      {subTab === "entries" && (
        <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden">
          <div className="p-3 border-b border-[color:var(--ledger-hairline)] flex flex-wrap items-center justify-between gap-2 ledger-recessed-subtle">
            <select
              aria-label="Filter jenis transaksi akuntansi"
              value={entryFilter}
              onChange={(e) => setEntryFilter(e.target.value)}
              className="h-9 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] px-2.5 text-xs"
            >
              <option value="ALL">Semua Jenis Transaksi</option>
              {ENTRY_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <span className="text-xs text-[var(--ledger-muted)] tabular-nums">
              {entries.length} transaksi tercatat
            </span>
          </div>

          {entriesLoading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Memuat transaksi...</span>
            </div>
          ) : entriesError ? (
            <LedgerStateBlock
              variant="error"
              title="Gagal memuat transaksi akuntansi"
              description="Terjadi gangguan koneksi ke server."
              actions={
                <Button size="sm" variant="outline" onClick={() => refetchEntries()}>
                  Coba Lagi
                </Button>
              }
            />
          ) : entries.length === 0 ? (
            <LedgerStateBlock
              variant="empty"
              icon={<Wallet className="w-6 h-6" />}
              title="Belum ada transaksi Modal, Prive, atau Non-Operasional"
              description="Klik Catat Transaksi untuk mencatat setor modal, prive pemilik, selisih kasir, pajak, atau deposit."
            />
          ) : (
            <div className="divide-y divide-[color:var(--ledger-hairline)]">
              {entries.map((row) => (
                <div
                  key={row.id}
                  className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs ledger-hover-recessed"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge variant="outline" className="text-[10px] font-semibold">
                        {row.entry_label || row.entry_type}
                      </Badge>
                      <span className="font-mono-ledger text-[11px] text-[var(--ledger-muted)]">
                        {row.account_code || "-"}
                      </span>
                      <span className="text-[var(--ledger-ink)] font-medium">
                        {formatDateId(row.entry_date)}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--ledger-muted)] flex items-center gap-2 flex-wrap">
                      {row.bank_account_name && (
                        <span>Rekening: <strong className="text-[var(--ledger-ink)]">{row.bank_account_name}</strong></span>
                      )}
                      {row.counterparty && <span>Pihak: {row.counterparty}</span>}
                      {row.reference_no && <span>Ref: {row.reference_no}</span>}
                      {row.performed_by && <span>Oleh: {row.performed_by}</span>}
                    </div>
                    {row.notes && <p className="text-[11px] text-[var(--ledger-muted)]">{row.notes}</p>}
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    <div className="text-right">
                      <div
                        className={`text-sm font-bold tabular-nums ${
                          row.direction === "in"
                            ? "text-[var(--signal-cleared)]"
                            : row.direction === "out"
                            ? "text-[var(--signal-unpaid)]"
                            : "text-[var(--ledger-ink)]"
                        }`}
                      >
                        {row.direction === "in" ? "+" : row.direction === "out" ? "-" : ""}
                        {formatRupiah(row.amount)}
                      </div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">
                        {row.direction === "in" ? "Kas Masuk" : row.direction === "out" ? "Kas Keluar" : "Akrual Non-Kas"}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {row.proof_url && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setPreviewProof({
                              url: row.proof_url!,
                              name: row.proof_name,
                              title: row.entry_label || row.entry_type,
                            })
                          }
                          className="min-h-[36px] px-2 text-xs gap-1"
                          aria-label="Lihat bukti"
                        >
                          <FileImage className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => openEditEntry(row)}
                        className="min-h-[36px] px-2 text-xs"
                        aria-label="Edit transaksi"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      {isAdmin && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            if (window.confirm("Hapus transaksi akuntansi ini?")) {
                              deleteEntryMutation.mutate(row.id);
                            }
                          }}
                          className="min-h-[36px] px-2 text-xs text-rose-700 hover:bg-rose-50 dark:text-rose-400"
                          aria-label="Hapus transaksi"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PANEL 2: LOANS */}
      {subTab === "loans" && (
        <div className="space-y-3">
          {loansLoading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Memuat pinjaman...</span>
            </div>
          ) : loansError ? (
            <LedgerStateBlock
              variant="error"
              title="Gagal memuat fasilitas pinjaman"
              description="Periksa koneksi lalu coba muat ulang."
              actions={
                <Button size="sm" variant="outline" onClick={() => refetchLoans()}>
                  Coba Lagi
                </Button>
              }
            />
          ) : loans.length === 0 ? (
            <LedgerStateBlock
              variant="empty"
              icon={<Banknote className="w-6 h-6" />}
              title="Belum ada fasilitas pinjaman / kredit usaha"
              description="Pinjaman KUR, modal kerja, atau leasing mesin dicatat di sini untuk memisahkan cicilan pokok vs bunga."
            />
          ) : (
            loans.map((loan) => (
              <div
                key={loan.id}
                className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3 text-xs"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-[var(--ledger-ink)]">{loan.loan_name}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {loan.lender_name}
                      </Badge>
                      <Badge
                        className={
                          loan.status === "paid_off"
                            ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                            : "bg-amber-100 text-amber-800 border-amber-300"
                        }
                      >
                        {loan.status === "paid_off" ? "Lunas" : "Aktif"}
                      </Badge>
                    </div>
                    <div className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                      Cair {formatDateId(loan.disbursement_date)} ke {loan.bank_account_name || "-"} • Tenor {loan.tenor_months} bln ({loan.interest_rate_pct}%)
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {loan.status !== "paid_off" && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          setInstLoan(loan);
                          setInstDate(new Date().toISOString().slice(0, 10));
                          setInstPrincipal("");
                          setInstInterest("0");
                          setInstAdminFee("0");
                          setInstBankId(loan.bank_account_id ? String(loan.bank_account_id) : "");
                          setInstRef("");
                          setInstProofUrl("");
                          setInstProofName("");
                        }}
                        className="min-h-[38px] text-xs font-semibold"
                      >
                        Bayar Cicilan
                      </Button>
                    )}
                    {isAdmin && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (window.confirm(`Hapus pinjaman "${loan.loan_name}"?`)) {
                            deleteLoan(loan.id).then(() => {
                              toast.success("Pinjaman dihapus.");
                              invalidateAll();
                            });
                          }
                        }}
                        className="min-h-[38px] px-2.5 text-rose-700 dark:text-rose-400"
                        aria-label="Hapus pinjaman"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
                  <div>
                    <div className="text-[10px] text-[var(--ledger-muted)]">Pokok Awal</div>
                    <div className="font-bold tabular-nums">{formatRupiah(loan.principal_amount)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--ledger-muted)]">Pokok Terbayar</div>
                    <div className="font-bold text-[var(--signal-cleared)] tabular-nums">{formatRupiah(loan.paid_principal)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--ledger-muted)]">Sisa Hutang Pokok</div>
                    <div className="font-bold text-[var(--signal-unpaid)] tabular-nums">{formatRupiah(loan.remaining_principal)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--ledger-muted)]">Total Bunga + Admin</div>
                    <div className="font-bold tabular-nums">{formatRupiah(loan.total_interest_paid + loan.total_admin_fee_paid)}</div>
                  </div>
                </div>

                {loan.installments.length > 0 && (
                  <div className="pt-2 border-t border-[color:var(--ledger-hairline)] space-y-1.5">
                    <div className="text-[11px] font-semibold text-[var(--ledger-muted)]">
                      Riwayat Cicilan ({loan.installments.length})
                    </div>
                    {loan.installments.map((inst) => (
                      <div
                        key={inst.id}
                        className="flex flex-wrap items-center justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900"
                      >
                        <div>
                          <span className="font-semibold">Cicilan #{inst.installment_no}</span> • {formatDateId(inst.payment_date)} •{" "}
                          {inst.bank_account_name || "-"}
                          {inst.reference_no && ` • Ref ${inst.reference_no}`}
                        </div>
                        <div className="flex items-center gap-2 tabular-nums">
                          <span>Pokok {formatRupiah(inst.principal_amount)} + Bunga/Admin {formatRupiah(inst.interest_amount + inst.admin_fee)}</span>
                          {inst.proof_url && (
                            <button
                              type="button"
                              onClick={() => setPreviewProof({ url: inst.proof_url!, name: inst.proof_name, title: `Cicilan #${inst.installment_no}` })}
                              className="text-blue-700 dark:text-blue-400 underline"
                            >
                              Bukti
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm("Hapus riwayat cicilan ini?")) {
                                  deleteLoanInstallment(loan.id, inst.id).then(() => {
                                    toast.success("Cicilan dihapus.");
                                    invalidateAll();
                                  });
                                }
                              }}
                              className="text-rose-700 dark:text-rose-400 underline"
                            >
                              Hapus
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* PANEL 3: KASBON KARYAWAN */}
      {subTab === "kasbon" && (
        <div className="space-y-3">
          {kasbonLoading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Memuat data kasbon...</span>
            </div>
          ) : kasbonError ? (
            <LedgerStateBlock
              variant="error"
              title="Gagal memuat kasbon karyawan"
              description="Periksa koneksi lalu coba muat ulang."
              actions={
                <Button size="sm" variant="outline" onClick={() => refetchKasbon()}>
                  Coba Lagi
                </Button>
              }
            />
          ) : employeeLoans.length === 0 ? (
            <LedgerStateBlock
              variant="empty"
              icon={<HandCoins className="w-6 h-6" />}
              title="Belum ada kasbon karyawan tercatat"
              description="Kasbon dicatat sebagai Piutang Karyawan dan dilunasi lewat transfer kas atau potongan gaji."
            />
          ) : (
            employeeLoans.map((k) => (
              <div
                key={k.id}
                className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-2.5 text-xs"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-[var(--ledger-ink)]">{k.employee_name}</span>
                      <Badge
                        className={
                          k.status === "paid"
                            ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                            : "bg-amber-100 text-amber-800 border-amber-300"
                        }
                      >
                        {k.status === "paid" ? "Lunas" : k.status === "partial" ? "Cicil Sebagian" : "Aktif"}
                      </Badge>
                    </div>
                    <div className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                      Tanggal {formatDateId(k.loan_date)} • Dari {k.bank_account_name || "-"}
                      {k.due_date ? ` • Tempo ${formatDateId(k.due_date)}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="text-right tabular-nums">
                      <div className="font-bold text-sm text-[var(--ledger-ink)]">{formatRupiah(k.amount)}</div>
                      <div className="text-[11px] text-[var(--signal-unpaid)]">
                        Sisa: {formatRupiah(k.remaining_amount)}
                      </div>
                    </div>
                    {k.status !== "paid" && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          setPayingKasbon(k);
                          setKpDate(new Date().toISOString().slice(0, 10));
                          setKpAmount(String(k.remaining_amount));
                          setKpMethod("cash_transfer");
                          setKpBankId(k.bank_account_id ? String(k.bank_account_id) : "");
                          setKpRef("");
                          setKpProofUrl("");
                          setKpProofName("");
                        }}
                        className="min-h-[38px] text-xs font-semibold"
                      >
                        Pelunasan
                      </Button>
                    )}
                    {isAdmin && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (window.confirm(`Hapus kasbon ${k.employee_name}?`)) {
                            deleteEmployeeLoan(k.id).then(() => {
                              toast.success("Kasbon dihapus.");
                              invalidateAll();
                            });
                          }
                        }}
                        className="min-h-[38px] px-2 text-rose-700 dark:text-rose-400"
                        aria-label="Hapus kasbon"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
                {k.payments.length > 0 && (
                  <div className="pt-2 border-t border-[color:var(--ledger-hairline)] space-y-1">
                    {k.payments.map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-wrap items-center justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900"
                      >
                        <span>
                          {formatDateId(p.payment_date)} •{" "}
                          {p.payment_method === "payroll_deduction" ? "Potong Gaji" : `Setor (${p.bank_account_name || "-"})`}
                        </span>
                        <div className="flex items-center gap-2 tabular-nums">
                          <span className="font-semibold text-[var(--signal-cleared)]">{formatRupiah(p.amount)}</span>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm("Hapus pelunasan kasbon ini?")) {
                                  deleteEmployeeLoanPayment(k.id, p.id).then(() => {
                                    toast.success("Pelunasan dihapus.");
                                    invalidateAll();
                                  });
                                }
                              }}
                              className="text-rose-700 dark:text-rose-400 underline"
                            >
                              Hapus
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Dialog: Create/Edit Accounting Entry */}
      <Dialog
        open={entryModalOpen}
        onOpenChange={(open) => {
          if (!open) entryCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingEntry ? "Edit Transaksi Akuntansi" : "Catat Transaksi Akuntansi Baru"}</DialogTitle>
            <DialogDescription>
              Setiap mutasi tercatat pada Cashflow, Saldo Rekening, Laporan SAK EMKM, dan Audit Log.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <Label htmlFor="ae-type">Jenis Transaksi</Label>
              <select
                id="ae-type"
                value={eType}
                onChange={(e) => handleEntryTypeChange(e.target.value as AccountingEntryType)}
                className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs"
              >
                {ENTRY_TYPE_OPTIONS.filter((o) => !o.adminOnly || isAdmin).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            {eType === "cash_over_short" && (
              <div>
                <Label htmlFor="ae-dir">Arah Selisih Kasir</Label>
                <select
                  id="ae-dir"
                  value={eDirection}
                  onChange={(e) => setEDirection(e.target.value as "in" | "out")}
                  className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs"
                >
                  <option value="in">Lebih Kas / Cash Over (+Kas)</option>
                  <option value="out">Kurang Kas / Cash Short (-Kas)</option>
                </select>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="ae-date">Tanggal Transaksi</Label>
                <Input id="ae-date" type="date" value={eDate} onChange={(e) => setEDate(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label htmlFor="ae-amt">Nominal (Rp)</Label>
                <Input id="ae-amt" type="number" min="1" value={eAmount} onChange={(e) => setEAmount(e.target.value)} placeholder="500000" className="mt-1 h-10 text-xs" />
              </div>
            </div>
            {eDirection !== "none" && (
              <div>
                <Label htmlFor="ae-bank">Rekening Kas / Bank Terkait</Label>
                <select
                  id="ae-bank"
                  value={eBankId}
                  onChange={(e) => setEBankId(e.target.value)}
                  className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.name} ({a.bank_name})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="ae-cp">Pihak Terkait / Nama</Label>
                <Input id="ae-cp" value={eCounterparty} onChange={(e) => setECounterparty(e.target.value)} placeholder="Owner / Kasir / KPP / Supplier" className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label htmlFor="ae-ref">No. Referensi / NTPN</Label>
                <Input id="ae-ref" value={eRef} onChange={(e) => setERef(e.target.value)} placeholder="Opsional" className="mt-1 h-10 text-xs" />
              </div>
            </div>
            <div>
              <Label htmlFor="ae-by">Dicatat / Dilakukan Oleh</Label>
              <Input id="ae-by" value={eBy} onChange={(e) => setEBy(e.target.value)} className="mt-1 h-10 text-xs" />
            </div>
            <div>
              <Label htmlFor="ae-notes">Keterangan</Label>
              <Input id="ae-notes" value={eNotes} onChange={(e) => setENotes(e.target.value)} placeholder="Catatan transaksi..." className="mt-1 h-10 text-xs" />
            </div>
            <div>
              <Label>Bukti Transfer / Dokumen (Maks 10 MB)</Label>
              <div className="mt-1 flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed cursor-pointer text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-900">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{isUploadingProof ? "Mengunggah..." : eProofName || "Pilih Foto/PDF (Maks 10 MB)"}</span>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleUploadFile(f, (url, name) => { setEProofUrl(url); setEProofName(name); });
                    }}
                  />
                </label>
                {eProofUrl && (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                )}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={entryCloseGuard.requestClose} className="min-h-[44px] sm:min-h-[36px]">Batal</Button>
            <Button type="button" disabled={saveEntryMutation.isPending || isUploadingProof} onClick={() => saveEntryMutation.mutate()} className="min-h-[44px] sm:min-h-[36px]">
              {saveEntryMutation.isPending ? "Menyimpan..." : "Simpan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Create Loan */}
      <Dialog
        open={loanModalOpen}
        onOpenChange={(open) => {
          if (!open) loanCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Catat Fasilitas Pinjaman Baru</DialogTitle>
            <DialogDescription>Dana pencairan menambah saldo rekening tujuan dan dicatat pada Kewajiban Pinjaman.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <Label>Nama Pinjaman</Label>
              <Input value={lName} onChange={(e) => setLName(e.target.value)} placeholder="Contoh: KUR BRI / Leasing Oven" className="mt-1 h-10 text-xs" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>Pemberi Pinjaman</Label>
                <Input value={lLender} onChange={(e) => setLLender(e.target.value)} placeholder="Bank BRI / Leasing" className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Jenis</Label>
                <select value={lType} onChange={(e) => setLType(e.target.value as any)} className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs">
                  <option value="bank_loan">Pinjaman Bank / KUR</option>
                  <option value="leasing">Leasing Mesin / Kendaraan</option>
                  <option value="other_loan">Pinjaman Lainnya</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Label>Tgl Pencairan</Label>
                <Input type="date" value={lDate} onChange={(e) => setLDate(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Pokok Pinjaman (Rp)</Label>
                <Input type="number" value={lPrincipal} onChange={(e) => setLPrincipal(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Tenor (Bulan)</Label>
                <Input type="number" value={lTenor} onChange={(e) => setLTenor(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>Bunga (%/thn)</Label>
                <Input type="number" step="0.1" value={lRate} onChange={(e) => setLRate(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Masuk ke Rekening</Label>
                <select value={lBankId} onChange={(e) => setLBankId(e.target.value)} className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs">
                  {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                </select>
              </div>
            </div>
            <div>
              <Label>No. Referensi &amp; Catatan</Label>
              <Input value={lNotes} onChange={(e) => setLNotes(e.target.value)} placeholder="Catatan akad/kontrak..." className="mt-1 h-10 text-xs" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={loanCloseGuard.requestClose} className="min-h-[44px] sm:min-h-[36px]">Batal</Button>
            <Button type="button" disabled={createLoanMutation.isPending} onClick={() => createLoanMutation.mutate()} className="min-h-[44px] sm:min-h-[36px]">Simpan Pinjaman</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Record Loan Installment */}
      <Dialog
        open={Boolean(instLoan)}
        onOpenChange={(o) => {
          if (!o) instCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Bayar Cicilan Pinjaman</DialogTitle>
            <DialogDescription>{instLoan?.loan_name} — Sisa Pokok {formatRupiah(instLoan?.remaining_principal || 0)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Tanggal Bayar</Label>
                <Input type="date" value={instDate} onChange={(e) => setInstDate(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Pokok Cicilan (Rp)</Label>
                <Input type="number" value={instPrincipal} onChange={(e) => setInstPrincipal(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Bunga (Rp)</Label>
                <Input type="number" value={instInterest} onChange={(e) => setInstInterest(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Biaya Admin (Rp)</Label>
                <Input type="number" value={instAdminFee} onChange={(e) => setInstAdminFee(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
            </div>
            <div>
              <Label>Dari Rekening</Label>
              <select value={instBankId} onChange={(e) => setInstBankId(e.target.value)} className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs">
                {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
              </select>
            </div>
            <div>
              <Label>No. Referensi</Label>
              <Input value={instRef} onChange={(e) => setInstRef(e.target.value)} className="mt-1 h-10 text-xs" />
            </div>
            <div>
              <Label>Bukti Transfer (Maks 10 MB)</Label>
              <label className="mt-1 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed cursor-pointer text-xs font-medium">
                <Upload className="w-3.5 h-3.5" />
                <span>{instProofName || "Pilih Bukti (Maks 10 MB)"}</span>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadFile(f, (url, name) => { setInstProofUrl(url); setInstProofName(name); });
                  }}
                />
              </label>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={instCloseGuard.requestClose} className="min-h-[44px] sm:min-h-[36px]">Batal</Button>
            <Button type="button" disabled={addInstallmentMutation.isPending || isUploadingProof} onClick={() => addInstallmentMutation.mutate()} className="min-h-[44px] sm:min-h-[36px]">
              Simpan Cicilan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Create Kasbon */}
      <Dialog
        open={kasbonModalOpen}
        onOpenChange={(open) => {
          if (!open) kasbonCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Catat Kasbon Karyawan</DialogTitle>
            <DialogDescription>Saldo kasbon tercatat sebagai Piutang Karyawan dan memotong saldo kas/bank sumber.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <Label>Nama Karyawan</Label>
              <Input value={kEmp} onChange={(e) => setKEmp(e.target.value)} placeholder="Nama staf" className="mt-1 h-10 text-xs" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Tgl Kasbon</Label>
                <Input type="date" value={kDate} onChange={(e) => setKDate(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Nominal (Rp)</Label>
                <Input type="number" value={kAmount} onChange={(e) => setKAmount(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Dari Rekening</Label>
                <select value={kBankId} onChange={(e) => setKBankId(e.target.value)} className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs">
                  {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                </select>
              </div>
              <div>
                <Label>Jatuh Tempo (Opsional)</Label>
                <Input type="date" value={kDueDate} onChange={(e) => setKDueDate(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
            </div>
            <div>
              <Label>Catatan</Label>
              <Input value={kNotes} onChange={(e) => setKNotes(e.target.value)} className="mt-1 h-10 text-xs" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={kasbonCloseGuard.requestClose} className="min-h-[44px] sm:min-h-[36px]">Batal</Button>
            <Button type="button" disabled={createKasbonMutation.isPending} onClick={() => createKasbonMutation.mutate()} className="min-h-[44px] sm:min-h-[36px]">Simpan Kasbon</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog: Pay Kasbon */}
      <Dialog
        open={Boolean(payingKasbon)}
        onOpenChange={(o) => {
          if (!o) kpCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Pelunasan Kasbon Karyawan</DialogTitle>
            <DialogDescription>{payingKasbon?.employee_name} — Sisa {formatRupiah(payingKasbon?.remaining_amount || 0)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Tanggal Bayar</Label>
                <Input type="date" value={kpDate} onChange={(e) => setKpDate(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
              <div>
                <Label>Nominal (Rp)</Label>
                <Input type="number" value={kpAmount} onChange={(e) => setKpAmount(e.target.value)} className="mt-1 h-10 text-xs" />
              </div>
            </div>
            <div>
              <Label>Metode Pelunasan</Label>
              <select value={kpMethod} onChange={(e) => setKpMethod(e.target.value as any)} className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs">
                <option value="cash_transfer">Setor Tunai / Transfer ke Rekening</option>
                <option value="payroll_deduction">Potong Gaji Bulanan</option>
              </select>
            </div>
            {kpMethod === "cash_transfer" && (
              <div>
                <Label>Masuk ke Rekening</Label>
                <select value={kpBankId} onChange={(e) => setKpBankId(e.target.value)} className="w-full mt-1 h-10 rounded-lg border border-input bg-background px-2.5 text-xs">
                  {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                </select>
              </div>
            )}
            <div>
              <Label>Bukti / Referensi</Label>
              <Input value={kpRef} onChange={(e) => setKpRef(e.target.value)} placeholder="No. Ref (opsional)" className="mt-1 h-10 text-xs" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={kpCloseGuard.requestClose} className="min-h-[44px] sm:min-h-[36px]">Batal</Button>
            <Button type="button" disabled={payKasbonMutation.isPending} onClick={() => payKasbonMutation.mutate()} className="min-h-[44px] sm:min-h-[36px]">Simpan Pelunasan</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TransferProofPreviewDialog
        open={Boolean(previewProof)}
        onOpenChange={(open) => !open && setPreviewProof(null)}
        url={previewProof?.url}
        fileName={previewProof?.name}
        title={previewProof?.title}
      />

      <DirtyCloseConfirmDialog
        open={entryCloseGuard.confirmOpen}
        onOpenChange={entryCloseGuard.setConfirmOpen}
        onConfirmDiscard={entryCloseGuard.confirmDiscard}
        onCancel={entryCloseGuard.cancelDiscard}
      />
      <DirtyCloseConfirmDialog
        open={loanCloseGuard.confirmOpen}
        onOpenChange={loanCloseGuard.setConfirmOpen}
        onConfirmDiscard={loanCloseGuard.confirmDiscard}
        onCancel={loanCloseGuard.cancelDiscard}
      />
      <DirtyCloseConfirmDialog
        open={instCloseGuard.confirmOpen}
        onOpenChange={instCloseGuard.setConfirmOpen}
        onConfirmDiscard={instCloseGuard.confirmDiscard}
        onCancel={instCloseGuard.cancelDiscard}
      />
      <DirtyCloseConfirmDialog
        open={kasbonCloseGuard.confirmOpen}
        onOpenChange={kasbonCloseGuard.setConfirmOpen}
        onConfirmDiscard={kasbonCloseGuard.confirmDiscard}
        onCancel={kasbonCloseGuard.cancelDiscard}
      />
      <DirtyCloseConfirmDialog
        open={kpCloseGuard.confirmOpen}
        onOpenChange={kpCloseGuard.setConfirmOpen}
        onConfirmDiscard={kpCloseGuard.confirmDiscard}
        onCancel={kpCloseGuard.cancelDiscard}
      />
    </div>
  );
};
