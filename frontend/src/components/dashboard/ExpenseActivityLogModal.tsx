import React, { useState, useEffect } from "react";
import { ExpenseLog } from "@/types";
import { getRecentExpenseLogs, exportExpenseLogsCsv, restoreDeletedExpense } from "@/lib/api";
import { formatRupiah, formatDateId, formatDateTimeId } from "@/lib/formatters";
import { TransferProofPreviewDialog } from "@/components/talangan/ReimburseSettleModal";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HighlightText, SearchMinCharHint } from "@/components/common/HighlightText";
import { getEffectiveSearchQuery } from "@/lib/searchHighlight";
import {
  History,
  Search,
  RefreshCw,
  PlusCircle,
  Edit,
  Trash2,
  CheckCircle2,
  ArrowRight,
  ArrowRightLeft,
  Download,
  RotateCcw,
  FileImage,
} from "lucide-react";

interface ExpenseActivityLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectExpense?: (expenseId: number) => void;
  onExpenseRestored?: () => void;
}

export const ExpenseActivityLogModal: React.FC<ExpenseActivityLogModalProps> = ({
  isOpen,
  onClose,
  onSelectExpense,
  onExpenseRestored,
}) => {
  const [logs, setLogs] = useState<ExpenseLog[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterAction, setFilterAction] = useState<string>("ALL");
  const [entityType, setEntityType] = useState<string>("ALL");
  const [previewProof, setPreviewProof] = useState<{
    url: string;
    name?: string | null;
    title?: string;
  } | null>(null);

  const fetchLogs = async () => {
    setIsLoading(true);
    try {
      const data = await getRecentExpenseLogs(100, { entity_type: entityType });
      setLogs(data || []);
    } catch (err) {
      console.error("Gagal memuat log aktivitas:", err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleExportCsv = async () => {
    setIsExporting(true);
    try {
      await exportExpenseLogsCsv(filterAction, search, entityType);
    } catch (err) {
      console.error("Gagal mengekspor CSV:", err);
      alert("Gagal mengekspor log ke CSV. Pastikan koneksi aman.");
    } finally {
      setIsExporting(false);
    }
  };

  const handleRestore = async (logId: number, itemName: string) => {
    if (!window.confirm(`Pulihkan transaksi belanja "${itemName}" kembali ke database?`)) {
      return;
    }
    setRestoringId(logId);
    setRestoreMessage(null);
    try {
      await restoreDeletedExpense(logId);
      setRestoreMessage(`Berhasil memulihkan "${itemName}" ke database.`);
      await fetchLogs();
      if (onExpenseRestored) {
        onExpenseRestored();
      }
    } catch (err: any) {
      console.error("Gagal memulihkan transaksi:", err);
      alert(err.response?.data?.detail || "Gagal memulihkan transaksi belanja.");
    } finally {
      setRestoringId(null);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchLogs();
      setRestoreMessage(null);
    }
  }, [isOpen, entityType]);

  const formatActorLabel = (actor: string) => {
    if (!actor) return "Sistem";
    if (actor.startsWith("telegram:")) {
      const tgId = actor.replace("telegram:", "");
      return `Telegram (User #${tgId})`;
    }
    if (actor === "dashboard:admin") return "Web Dashboard (Admin)";
    if (actor === "dashboard:admin_input") return "Web Dashboard (Admin Input)";
    if (actor.startsWith("dashboard:")) return `Web Dashboard (${actor.replace("dashboard:", "")})`;
    if (actor === "import:csv") return "Impor CSV";
    if (actor === "sync:sheets") return "Sinkronisasi Sheets";
    if (actor === "system") return "Sistem Otomatis";
    return actor;
  };

  const formatFieldLabel = (field: string) => {
    const map: Record<string, string> = {
      pay_status: "Status Bayar",
      total_price: "Total Harga",
      unit_price: "Harga Satuan",
      qty: "Jumlah (Qty)",
      item_name: "Nama Barang",
      supplier: "Toko / Supplier",
      category: "Kategori",
      expense_date: "Tanggal Nota",
      notes: "Catatan",
      invoice_number: "No. Invoice",
      is_reimbursement: "Status Reimburse",
      reimbursed_at: "Waktu Transfer Ganti",
      reimbursed_bank_account_id: "ID Rekening Sumber",
      reimbursed_by: "Ditransfer Oleh",
      reimbursed_method: "Metode Penggantian",
      reimbursed_ref: "No. Referensi",
      reimbursed_to_account: "Rekening Penerima",
      reimbursed_proof_url: "Bukti Transfer",
      reimbursed_proof_name: "File Bukti",
      reimbursed_notes: "Catatan Transfer",
      reimbursed_admin_fee: "Biaya Admin Transfer",
      transfer_date: "Tanggal Mutasi",
      transferred_at: "Waktu Transfer",
      from_account_id: "ID Rekening Asal",
      from_account_name: "Dari Rekening",
      to_account_id: "ID Rekening Tujuan",
      to_account_name: "Ke Rekening",
      amount: "Nominal Transfer",
      admin_fee: "Biaya Admin Bank",
      transfer_type: "Jenis Mutasi",
      reference_no: "No. Referensi",
      transferred_by: "Oleh Siapa",
      proof_url: "Bukti Transfer",
      proof_name: "File Bukti",
      entry_type: "Jenis Pencatatan",
      lender_name: "Kreditur / Pemberi Pinjaman",
      employee_name: "Karyawan",
      principal_amount: "Pokok Pinjaman",
      interest_amount: "Bunga Pinjaman",
      payment_type: "Jenis Pembayaran",
      period_year: "Tahun Periode",
      period_month: "Bulan Periode",
      variance_value: "Nilai Selisih Opname",
      total_debit: "Total Debit",
      total_credit: "Total Kredit",
    };
    return map[field] || field;
  };

  const formatValue = (field: string, val: any) => {
    if (val === null || val === undefined || val === "") return "-";
    if (
      field.includes("price") ||
      field === "total_price" ||
      field === "unit_price" ||
      field === "reimbursed_admin_fee" ||
      field === "amount" ||
      field === "admin_fee"
    ) {
      const num = Number(val);
      return !isNaN(num) ? formatRupiah(num) : String(val);
    }
    if (field === "reimbursed_at" || field === "transferred_at") {
      return formatDateTimeId(String(val));
    }
    if (field === "is_reimbursement") {
      return val === true || val === "true" ? "Ya (Ditalangi)" : "Tidak (Reguler)";
    }
    return String(val);
  };

  const effectiveSearch = getEffectiveSearchQuery(search);

  const filteredLogs = logs.filter((log) => {
    if (filterAction === "TRANSFER") {
      if (!log.action.startsWith("TRANSFER_")) return false;
    } else if (filterAction === "REIMBURSEMENT") {
      const detailsLower = (log.details || "").toLowerCase();
      if (!detailsLower.includes("reimburs")) return false;
    } else if (filterAction === "CREATE") {
      const isCreate =
        log.action === "CREATE" ||
        log.action.endsWith("_CREATE") ||
        log.action === "LOAN_INSTALLMENT" ||
        log.action === "EMPLOYEE_LOAN_PAYMENT" ||
        log.action === "INCOMING_PAYMENT" ||
        log.action === "PREPAID_AMORTIZATION";
      if (!isCreate) return false;
    } else if (filterAction === "UPDATE") {
      if (log.action !== "UPDATE" && !log.action.endsWith("_UPDATE")) return false;
    } else if (filterAction === "DELETE") {
      if (log.action !== "DELETE" && !log.action.endsWith("_DELETE")) return false;
    } else if (filterAction !== "ALL" && log.action !== filterAction) {
      return false;
    }
    if (!effectiveSearch) return true;
    const query = effectiveSearch.toLowerCase();
    const actorMatch = log.actor.toLowerCase().includes(query);
    const detailsMatch = log.details?.toLowerCase().includes(query) || false;
    const actionMatch = log.action.toLowerCase().includes(query);
    const idMatch =
      (log.expense_id ? String(log.expense_id).includes(query) : false) ||
      (log.entity_id ? String(log.entity_id).includes(query) : false);
    return actorMatch || detailsMatch || actionMatch || idMatch;
  });

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col rounded-3xl p-6 sm:p-7">
        <DialogHeader className="mb-2 shrink-0">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <History className="w-5 h-5 text-indigo-600" />
              <DialogTitle className="text-lg font-bold text-slate-900">
                Log Aktivitas & Perubahan Data Belanja
              </DialogTitle>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleExportCsv}
                disabled={isExporting || logs.length === 0}
                className="h-8 rounded-xl text-xs gap-1.5 text-slate-700 hover:text-slate-900"
              >
                <Download className={`w-3.5 h-3.5 ${isExporting ? "animate-spin" : ""}`} />
                <span>{isExporting ? "Mengekspor..." : "Ekspor CSV"}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={fetchLogs}
                disabled={isLoading}
                className="h-8 rounded-xl text-xs gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
                <span>Segarkan</span>
              </Button>
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Mencatat setiap aksi penambahan, koreksi nominal/status, dan penghapusan data belanja secara transparan.
          </p>
          {restoreMessage && (
            <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{restoreMessage}</span>
            </div>
          )}
        </DialogHeader>

        {/* Filter bar */}
        <div className="flex flex-col sm:flex-row gap-2 my-2 shrink-0">
          <div className="flex-1">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari berdasarkan nama barang, aktor, ID..."
                className="pl-8 h-9 text-xs rounded-xl"
              />
            </div>
            <SearchMinCharHint query={search} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pb-1 sm:pb-0">
            <select
              aria-label="Filter modul entitas log"
              value={entityType}
              onChange={(e) => setEntityType(e.target.value)}
              className="h-8 rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700 font-medium"
            >
              <option value="ALL">Semua Modul</option>
              <option value="expense">Pengeluaran &amp; Talangan</option>
              <option value="bank_transfer">Transfer Rekening</option>
              <option value="accounting_entry">Modal, Prive &amp; Pajak</option>
              <option value="loan">Pinjaman &amp; Angsuran</option>
              <option value="employee_loan">Kasbon Karyawan</option>
              <option value="incoming">Penjualan / DP / Piutang</option>
              <option value="prepaid">Beban Dibayar Dimuka</option>
              <option value="inventory_opname">Stock Opname &amp; Waste</option>
              <option value="journal_adjustment">Jurnal Penyesuaian</option>
              <option value="period_lock">Kunci Periode (Tutup Buku)</option>
            </select>
            {[
              { id: "ALL", label: "Semua" },
              { id: "CREATE", label: "Dibuat" },
              { id: "UPDATE", label: "Diedit" },
              { id: "STATUS_CHANGE", label: "Status" },
              { id: "REIMBURSEMENT", label: "Talangan" },
              { id: "TRANSFER", label: "Pemindahan Dana" },
              { id: "DELETE", label: "Dihapus" },
              { id: "RESTORE", label: "Dipulihkan" },
            ].map((f) => (
              <Button
                key={f.id}
                type="button"
                variant={filterAction === f.id ? "default" : "outline"}
                size="sm"
                onClick={() => setFilterAction(f.id)}
                className={`h-8 rounded-xl text-xs px-2.5 ${
                  filterAction === f.id
                    ? "bg-slate-900 text-white font-semibold"
                    : "text-slate-600 bg-white"
                }`}
              >
                {f.label}
              </Button>
            ))}
          </div>
        </div>

        {/* Log list */}
        <div className="flex-1 overflow-y-auto space-y-2 pr-1 min-h-[300px]">
          {isLoading && logs.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-400">
              <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-slate-300" />
              Memuat data log aktivitas...
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-400 border border-dashed rounded-2xl">
              Tidak ada catatan log yang sesuai dengan filter.
            </div>
          ) : (
            filteredLogs.map((log) => {
              let parsed: any = null;
              try {
                parsed = log.details ? JSON.parse(log.details) : null;
              } catch {}

              const isTransferAction = log.action.startsWith("TRANSFER_");
              const subAction = parsed?.sub_action || "";
              const isCreateAction =
                log.action === "CREATE" ||
                log.action.endsWith("_CREATE") ||
                log.action === "LOAN_INSTALLMENT" ||
                log.action === "EMPLOYEE_LOAN_PAYMENT" ||
                log.action === "INCOMING_PAYMENT" ||
                log.action === "PREPAID_AMORTIZATION" ||
                log.action === "PERIOD_UNLOCK";
              const isDeleteAction =
                log.action === "DELETE" || log.action.endsWith("_DELETE");
              const isPeriodAction = log.action === "PERIOD_LOCK" || log.action === "PERIOD_UNLOCK";

              const actionColor =
                isCreateAction
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : isDeleteAction
                  ? "bg-rose-50 text-rose-700 border-rose-200"
                  : isPeriodAction
                  ? "bg-amber-50 text-amber-800 border-amber-200"
                  : log.action === "STATUS_CHANGE" || subAction.startsWith("REIMBURSEMENT_")
                  ? "bg-purple-50 text-purple-700 border-purple-200"
                  : log.action === "RESTORE"
                  ? "bg-teal-50 text-teal-700 border-teal-200"
                  : log.action === "TRANSFER_UPDATE"
                  ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                  : "bg-blue-50 text-blue-700 border-blue-200";

              const actionIcon =
                isCreateAction ? (
                  <PlusCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                ) : isDeleteAction ? (
                  <Trash2 className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                ) : log.action === "STATUS_CHANGE" || subAction.startsWith("REIMBURSEMENT_") ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                ) : log.action === "RESTORE" ? (
                  <RotateCcw className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                ) : isTransferAction ? (
                  <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                ) : (
                  <Edit className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                );

              const actionLabelMap: Record<string, string> = {
                CREATE: "Pencatatan Baru",
                DELETE: "Data Dihapus",
                STATUS_CHANGE: "Status Bayar Diubah",
                RESTORE: "Data Dipulihkan",
                TRANSFER_CREATE: "Transfer Rekening Baru",
                TRANSFER_UPDATE: "Ubah Transfer Rekening",
                TRANSFER_DELETE: "Hapus Transfer Rekening",
                ACCOUNTING_ENTRY_CREATE: "Catat Modal/Prive/Non-Op",
                ACCOUNTING_ENTRY_UPDATE: "Edit Catatan Akuntansi",
                ACCOUNTING_ENTRY_DELETE: "Hapus Catatan Akuntansi",
                LOAN_CREATE: "Catat Pinjaman Baru",
                LOAN_INSTALLMENT: "Bayar Angsuran Pinjaman",
                LOAN_INSTALLMENT_DELETE: "Hapus Angsuran Pinjaman",
                LOAN_DELETE: "Hapus Fasilitas Pinjaman",
                EMPLOYEE_LOAN_CREATE: "Catat Kasbon Karyawan",
                EMPLOYEE_LOAN_PAYMENT: "Bayar / Potong Kasbon",
                EMPLOYEE_LOAN_PAYMENT_DELETE: "Hapus Cicilan Kasbon",
                EMPLOYEE_LOAN_DELETE: "Hapus Kasbon Karyawan",
                INCOMING_PAYMENT: "Pelunasan / DP Masuk",
                INCOMING_REFUND: "Refund Penjualan",
                INCOMING_PAYMENT_DELETE: "Hapus Pembayaran Masuk",
                PREPAID_CREATE: "Catat Beban Dibayar Dimuka",
                PREPAID_AMORTIZATION: "Amortisasi Prepaid",
                PREPAID_DELETE: "Hapus Prepaid Expense",
                INVENTORY_OPNAME_CREATE: "Stock Opname / Waste",
                INVENTORY_OPNAME_DELETE: "Hapus Opname Persediaan",
                JOURNAL_CREATE: "Jurnal Penyesuaian Baru",
                JOURNAL_DELETE: "Hapus Jurnal Penyesuaian",
                PERIOD_LOCK: "Kunci Periode (Tutup Buku)",
                PERIOD_UNLOCK: "Buka Kunci Periode",
              };

              const actionLabel =
                actionLabelMap[log.action] ||
                (subAction === "REIMBURSEMENT_SETTLE"
                  ? "Talangan Diganti"
                  : subAction === "REIMBURSEMENT_UPDATE"
                  ? "Edit Transfer Talangan"
                  : subAction === "REIMBURSEMENT_UNMARK"
                  ? "Batal Ganti Talangan"
                  : "Perubahan Data");

              const entityLabelMap: Record<string, string> = {
                bank_transfer: "Transfer",
                accounting_entry: "Akuntansi",
                loan: "Pinjaman",
                employee_loan: "Kasbon",
                incoming: "Penjualan/Piutang",
                prepaid: "Prepaid",
                inventory_opname: "Opname",
                journal_adjustment: "Jurnal",
                period_lock: "Tutup Buku",
              };

              const snapshotTitle =
                parsed?.item_name ||
                parsed?.receipt_no ||
                parsed?.description ||
                parsed?.lender_name ||
                parsed?.employee_name ||
                parsed?.title ||
                parsed?.entry_type ||
                (parsed?.period_year && parsed?.period_month
                  ? `Periode ${parsed.period_month}/${parsed.period_year}`
                  : null);

              const proofFromSnapshot =
                parsed?.proof_url ||
                parsed?.changes?.reimbursed_proof_url?.new ||
                parsed?.changes?.proof_url?.new ||
                null;
              const proofNameFromSnapshot =
                parsed?.proof_name ||
                parsed?.changes?.reimbursed_proof_name?.new ||
                parsed?.changes?.proof_name?.new ||
                null;

              return (
                <div
                  key={log.id}
                  className="bg-white border border-slate-200/90 rounded-2xl p-3 text-xs shadow-xs hover:border-slate-300 transition-colors"
                >
                  <div className="flex items-center justify-between gap-1 flex-wrap mb-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${actionColor}`}>
                        {actionIcon}
                        <span>{actionLabel}</span>
                      </span>
                      {log.expense_id ? (
                        <button
                          type="button"
                          onClick={() => onSelectExpense?.(log.expense_id!)}
                          className="font-mono text-[11px] text-slate-500 hover:text-indigo-700 font-medium underline"
                        >
                          Pengeluaran #{log.expense_id}
                        </button>
                      ) : log.entity_id ? (
                        <span className="font-mono text-[11px] text-indigo-700 font-medium">
                          {entityLabelMap[log.entity_type || ""] || "Entitas"} #{log.entity_id}
                        </span>
                      ) : log.entity_type ? (
                        <span className="font-mono text-[11px] text-indigo-700 font-medium">
                          {entityLabelMap[log.entity_type] || log.entity_type}
                        </span>
                      ) : null}
                      {snapshotTitle && log.action !== "CREATE" && (
                        <span className="text-[11px] font-semibold text-slate-700 truncate max-w-[220px]">
                          · {snapshotTitle}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {formatDateTimeId(log.created_at, true)}
                    </span>
                  </div>

                  {/* Actor tag */}
                  <div className="text-[11px] text-slate-600 mb-1 flex items-center justify-between gap-2 flex-wrap font-medium">
                    <div className="flex items-center gap-1">
                      <span className="text-slate-400">Pelaksana:</span>
                      <span className="text-slate-800 font-semibold">
                        <HighlightText text={formatActorLabel(log.actor)} query={effectiveSearch} />
                      </span>
                    </div>
                    {proofFromSnapshot && (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewProof({
                            url: proofFromSnapshot,
                            name: proofNameFromSnapshot,
                            title: `Bukti Transfer (${actionLabel})`,
                          })
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 underline"
                      >
                        <FileImage className="w-3 h-3" />
                        <span>Lihat Bukti Transfer</span>
                      </button>
                    )}
                  </div>

                  {/* Bank Transfer Create/Delete snapshot summary */}
                  {(log.action === "TRANSFER_CREATE" || log.action === "TRANSFER_DELETE") && parsed && (() => {
                    const snap = log.action === "TRANSFER_DELETE" ? (parsed.deleted_transfer || parsed) : parsed;
                    return (
                      <div className="mt-1.5 pt-1.5 border-t border-slate-100 text-[11px] text-slate-700 flex items-center justify-between flex-wrap gap-2">
                        <div>
                          <span className="font-semibold text-rose-700">{snap.from_account_name || "-"}</span>
                          <span className="mx-1 text-slate-400">-&gt;</span>
                          <span className="font-semibold text-emerald-700">{snap.to_account_name || "-"}</span>
                          {snap.transferred_by && (
                            <span className="text-slate-500"> · Oleh {snap.transferred_by}</span>
                          )}
                          {snap.reference_no && (
                            <span className="text-slate-500"> · Ref {snap.reference_no}</span>
                          )}
                        </div>
                        <div className="font-bold text-slate-900 tabular-nums">
                          {formatRupiah(snap.amount || 0)}
                          {Number(snap.admin_fee || 0) > 0 && (
                            <span className="text-[10px] font-normal text-slate-500 ml-1">
                              (+admin {formatRupiah(snap.admin_fee)})
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Diff details if available */}
                  {parsed?.changes && Object.keys(parsed.changes).length > 0 && (
                    <div className="mt-2 pt-2 border-t border-slate-100 space-y-1">
                      <div className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">
                        Rincian Nilai yang Diubah:
                      </div>
                      {Object.entries(parsed.changes).map(([field, diff]: [string, any]) => (
                        <div
                          key={field}
                          className="flex items-center gap-1.5 text-[11px] bg-slate-50 px-2 py-1 rounded-lg"
                        >
                          <span className="font-semibold text-slate-700 min-w-[110px]">
                            {formatFieldLabel(field)}:
                          </span>
                          <span className="line-through text-slate-400">
                            {formatValue(field, diff.old)}
                          </span>
                          <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="font-bold text-slate-900">
                            {formatValue(field, diff.new)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Details for CREATE */}
                  {log.action === "CREATE" && parsed && (
                    <div className="mt-1.5 pt-1.5 border-t border-slate-100 text-[11px] text-slate-600 flex items-center justify-between flex-wrap gap-1">
                      <div>
                        <span className="font-semibold text-slate-800">{parsed.item_name || "Barang"}</span>
                        {parsed.supplier && parsed.supplier !== "-" && (
                          <span className="text-slate-500"> • {parsed.supplier}</span>
                        )}
                        {parsed.category && (
                          <span className="text-slate-500"> • {parsed.category}</span>
                        )}
                      </div>
                      <div className="font-bold text-slate-900 tabular-nums">
                        {formatRupiah(parsed.total_price || 0)}
                      </div>
                    </div>
                  )}

                  {/* Details for RESTORE */}
                  {log.action === "RESTORE" && parsed && (
                    <div className="mt-1.5 pt-1.5 border-t border-teal-100 text-[11px] text-teal-800 bg-teal-50/50 p-2 rounded-xl flex items-center justify-between flex-wrap gap-1">
                      <div>
                        <span className="font-bold">Item dipulihkan:</span> {parsed.item_name || "Barang"} • ID Baru: #{log.expense_id}
                      </div>
                      <div className="font-bold text-teal-900 tabular-nums">
                        {formatRupiah(parsed.total_price || 0)}
                      </div>
                    </div>
                  )}

                  {/* Details for DELETE + Restore button */}
                  {log.action === "DELETE" && parsed?.deleted_expense && (
                    <div className="mt-1.5 pt-1.5 border-t border-rose-100 text-[11px] text-rose-800 bg-rose-50/50 p-2.5 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                      <div>
                        <div>
                          <span className="font-bold">Item yang dihapus:</span> {parsed.deleted_expense.item_name} ({formatRupiah(parsed.deleted_expense.total_price || 0)})
                        </div>
                        <div className="text-[10px] text-rose-600 mt-0.5">
                          Toko: {parsed.deleted_expense.supplier || "-"} • Tanggal: {parsed.deleted_expense.expense_date} • Kategori: {parsed.deleted_expense.category || "-"}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleRestore(log.id, parsed.deleted_expense.item_name)}
                        disabled={restoringId === log.id}
                        className="h-7 rounded-lg text-[11px] px-2.5 gap-1.5 text-emerald-700 bg-white hover:bg-emerald-50 hover:text-emerald-800 border-emerald-300 font-semibold shrink-0"
                      >
                        <RotateCcw className={`w-3 h-3 ${restoringId === log.id ? "animate-spin" : ""}`} />
                        <span>{restoringId === log.id ? "Memulihkan..." : "Pulihkan Data"}</span>
                      </Button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="pt-3 border-t border-slate-100 flex items-center justify-end shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="rounded-xl text-xs h-9 px-4"
          >
            Tutup
          </Button>
        </div>
      </DialogContent>

      <TransferProofPreviewDialog
        open={Boolean(previewProof)}
        onOpenChange={(open) => {
          if (!open) setPreviewProof(null);
        }}
        url={previewProof?.url}
        fileName={previewProof?.name}
        title={previewProof?.title}
      />
    </Dialog>
  );
};
