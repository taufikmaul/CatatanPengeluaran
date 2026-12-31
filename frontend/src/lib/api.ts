import axios from "axios";
import {
  Expense,
  ExpenseFormData,
  ExpenseInvoiceListResponse,
  ExpenseLog,
  ExpenseAuditResponse,
  Supplier,
  SupplierDetail,
  SupplierListResponse,
  SupplierTopItem,
  SupplierPriciestItem,
  SupplierDuplicateGroup,
  SupplierFormData,
  MasterDataOption,
  BackgroundJob,
  MasterItemMergeRequest,
  MasterItemMergeResponse,
  MasterItemAuditResponse,
  ReimbursementSummaryResponse,
  UnpaidSummaryResponse,
  DailyCashflowResponse,
  SalesImportAuditSummary,
  MonthlyBudgetDetailResponse,
  MaterialsReportResponse,
  ShippingReportResponse,
  SalesReportResponse,
  HppReportResponse,
  StorefrontSkuListResponse,
  StorefrontSkuCreatePayload,
  StorefrontSkuItem,
  StorefrontOpnameDailyResponse,
  StorefrontOpnameSubmitPayload,
  StorefrontOpnameSubmitResponse,
  StorefrontOpnameHistoryResponse,
} from "@/types";

export const api = axios.create({
  baseURL: "/api/v1",
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
    Accept: "application/json",
  },
});

function getCookieValue(name: string): string | null {
  if (typeof document === "undefined") return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

// Request interceptor to attach CSRF token for mutating requests (cookie-based auth)
api.interceptors.request.use((config) => {
  const method = (config.method || "get").toUpperCase();
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    const csrfToken = getCookieValue("catpen_csrf");
    if (csrfToken && config.headers) {
      config.headers["X-CSRF-Token"] = csrfToken;
    }
  }
  return config;
});

export async function exchangeSsoToken(token: string) {
  const res = await api.post("/auth/sso-exchange", { token });
  return res.data;
}

// Response interceptor to catch 401 unauthorized
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response && error.response.status === 401) {
      // Dispatch custom event for auth modal or redirect
      window.dispatchEvent(new CustomEvent("catpen:unauthorized"));
    }
    return Promise.reject(error);
  }
);

export async function scanExpenseOcr(
  file: File
): Promise<import("@/types").OcrScanResponse> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await api.post("/expenses/ocr", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data;
}

export async function getDraftWarningCount(): Promise<{ ok: boolean; count: number }> {
  const res = await api.get("/expenses/draft-warnings/count");
  return res.data;
}

export async function confirmExpenseUnit(
  expenseId: number,
  payload: {
    master_item_id?: number | null;
    packaging_id?: number | null;
    qty?: number;
    unit?: string;
    unit_price?: number;
    retail_qty?: number | null;
    retail_unit?: string | null;
    base_qty?: number | null;
    base_unit?: string | null;
  }
): Promise<Expense> {
  const res = await api.post(`/expenses/${expenseId}/confirm-unit`, payload);
  return res.data;
}

export async function createExpenseBatch(items: ExpenseFormData[]) {
  const res = await api.post("/expenses/batch", { items });
  return res.data;
}

export async function getAiAnalysis(month?: number, year?: number, forceRefresh = false) {
  const params = new URLSearchParams();
  if (month) params.append("month", String(month));
  if (year) params.append("year", String(year));
  if (forceRefresh) params.append("force_refresh", "true");
  const res = await api.get(`/reports/ai-analysis?${params.toString()}`);
  return res.data;
}

export async function getAccountingReport(month?: number, year?: number, monthEnd?: number) {
  const params = new URLSearchParams();
  if (month) params.append("month", String(month));
  if (monthEnd) params.append("month_end", String(monthEnd));
  if (year) params.append("year", String(year));
  const res = await api.get(`/reports/accounting?${params.toString()}`);
  return res.data;
}

export async function getExpenseUsers() {
  const res = await api.get("/expenses/users/list");
  return res.data;
}

export async function getMonthlyBudget(
  year?: number,
  month?: number
): Promise<MonthlyBudgetDetailResponse> {
  const params = new URLSearchParams();
  if (year) params.append("year", String(year));
  if (month) params.append("month", String(month));
  const res = await api.get(`/budgets?${params.toString()}`);
  return res.data;
}

export async function saveMonthlyBudget(payload: {
  year: number;
  month: number;
  total_budget: number;
  category_percentages: Record<string, number>;
}): Promise<MonthlyBudgetDetailResponse> {
  const res = await api.post("/budgets", payload);
  return res.data;
}

export async function copyMonthlyBudget(
  targetYear: number,
  targetMonth: number,
  sourceYear?: number,
  sourceMonth?: number,
  usePreviousCashBalance: boolean = false
): Promise<MonthlyBudgetDetailResponse> {
  const res = await api.post("/budgets/copy", {
    target_year: targetYear,
    target_month: targetMonth,
    source_year: sourceYear,
    source_month: sourceMonth,
    use_previous_cash_balance: usePreviousCashBalance,
  });
  return res.data;
}

export async function getExpenseLogs(expenseId: number): Promise<ExpenseLog[]> {
  const res = await api.get(`/expenses/${expenseId}/logs`);
  return res.data;
}

export async function getRecentExpenseLogs(
  limit: number = 50,
  params?: { entity_type?: string; action?: string; search?: string }
): Promise<ExpenseLog[]> {
  const q = new URLSearchParams();
  q.set("limit", String(limit));
  if (params?.entity_type && params.entity_type !== "ALL") q.set("entity_type", params.entity_type);
  if (params?.action && params.action !== "ALL") q.set("action", params.action);
  if (params?.search?.trim()) q.set("search", params.search.trim());
  const res = await api.get(`/expenses/logs/recent?${q.toString()}`);
  return res.data;
}

export async function exportExpenseLogsCsv(
  action?: string,
  search?: string,
  entityType?: string
): Promise<void> {
  const params = new URLSearchParams();
  if (entityType && entityType !== "ALL") params.append("entity_type", entityType);
  if (action && action !== "ALL") params.append("action", action);
  if (search?.trim()) params.append("search", search.trim());
  params.append("limit", "2000");

  const res = await api.get(`/expenses/logs/export?${params.toString()}`, {
    responseType: "blob",
  });

  const url = window.URL.createObjectURL(new Blob([res.data], { type: "text/csv;charset=utf-8;" }));
  const link = document.createElement("a");
  link.href = url;
  const timestamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  link.setAttribute("download", `log_aktivitas_belanja_${timestamp}.csv`);
  document.body.appendChild(link);
  link.click();
  link.parentNode?.removeChild(link);
  window.URL.revokeObjectURL(url);
}

export async function restoreDeletedExpense(logId: number): Promise<Expense> {
  const res = await api.post(`/expenses/logs/${logId}/restore`);
  return res.data;
}

export async function getExpenseAuditDuplicates(params?: {
  min_similarity?: number;
  month?: number;
  year?: number;
  category?: string;
  limit?: number;
}): Promise<ExpenseAuditResponse> {
  const query = new URLSearchParams();
  if (params?.min_similarity !== undefined) {
    query.set("min_similarity", params.min_similarity.toString());
  }
  if (params?.month !== undefined) {
    query.set("month", params.month.toString());
  }
  if (params?.year !== undefined) {
    query.set("year", params.year.toString());
  }
  if (params?.category) {
    query.set("category", params.category);
  }
  if (params?.limit !== undefined) {
    query.set("limit", params.limit.toString());
  }
  const queryStr = query.toString() ? `?${query.toString()}` : "";
  const res = await api.get(`/expenses/audit-duplicates${queryStr}`);
  return res.data;
}

// ──────────────────────────────────────────────
// Master Supplier / Toko API
// ──────────────────────────────────────────────

export async function getSuppliers(params?: {
  search?: string;
  is_active?: boolean;
  has_unpaid?: boolean;
  supplier_type?: "toko" | "kurir" | string;
  page?: number;
  limit?: number;
  sort_by?: string;
  sort_order?: string;
}): Promise<SupplierListResponse> {
  const query = new URLSearchParams();
  if (params?.search?.trim()) query.set("search", params.search.trim());
  if (params?.is_active !== undefined) query.set("is_active", String(params.is_active));
  if (params?.has_unpaid !== undefined) query.set("has_unpaid", String(params.has_unpaid));
  if (params?.supplier_type && params.supplier_type !== "all") query.set("supplier_type", params.supplier_type);
  if (params?.page) query.set("page", String(params.page));
  if (params?.limit) query.set("limit", String(params.limit));
  if (params?.sort_by) query.set("sort_by", params.sort_by);
  if (params?.sort_order) query.set("sort_order", params.sort_order);

  const queryStr = query.toString() ? `?${query.toString()}` : "";
  const res = await api.get(`/suppliers${queryStr}`);
  return res.data;
}

export async function getSupplierById(id: number): Promise<SupplierDetail> {
  const res = await api.get(`/suppliers/${id}`);
  return res.data;
}

export async function createSupplier(payload: SupplierFormData): Promise<Supplier> {
  const res = await api.post("/suppliers", payload);
  return res.data;
}

export async function updateSupplier(id: number, payload: Partial<SupplierFormData>): Promise<Supplier> {
  const res = await api.put(`/suppliers/${id}`, payload);
  return res.data;
}

export async function deleteSupplier(id: number): Promise<{ ok: boolean; message: string }> {
  const res = await api.delete(`/suppliers/${id}`);
  return res.data;
}

export async function getSupplierExpenses(
  id: number,
  params?: {
    start_date?: string;
    end_date?: string;
    category?: string;
    pay_status?: string;
    page?: number;
    limit?: number;
  }
): Promise<{
  ok: boolean;
  data: Expense[];
  total: number;
  page: number;
  per_page: number;
  total_pages: number;
}> {
  const query = new URLSearchParams();
  if (params?.start_date) query.set("start_date", params.start_date);
  if (params?.end_date) query.set("end_date", params.end_date);
  if (params?.category) query.set("category", params.category);
  if (params?.pay_status) query.set("pay_status", params.pay_status);
  if (params?.page) query.set("page", String(params.page));
  if (params?.limit) query.set("limit", String(params.limit));

  const queryStr = query.toString() ? `?${query.toString()}` : "";
  const res = await api.get(`/suppliers/${id}/expenses${queryStr}`);
  return res.data;
}

export async function updateSupplierExpensePayStatus(
  supplierId: number,
  expenseId: number,
  payStatus: string = "Lunas"
): Promise<Expense> {
  const res = await api.patch(`/suppliers/${supplierId}/expenses/${expenseId}/pay-status`, {
    pay_status: payStatus,
  });
  return res.data;
}

export async function getSupplierTopItems(id: number, limit: number = 10): Promise<SupplierTopItem[]> {
  const res = await api.get(`/suppliers/${id}/top-items?limit=${limit}`);
  return res.data;
}

export async function getSupplierPriciestItems(id: number, limit: number = 10): Promise<SupplierPriciestItem[]> {
  const res = await api.get(`/suppliers/${id}/priciest-items?limit=${limit}`);
  return res.data;
}

export async function createSupplierExpense(id: number, payload: ExpenseFormData): Promise<Expense> {
  const res = await api.post(`/suppliers/${id}/expenses`, payload);
  return res.data;
}

export async function deleteSupplierExpense(
  supplierId: number,
  expenseId: number
): Promise<{ ok: boolean; message: string }> {
  const res = await api.delete(`/suppliers/${supplierId}/expenses/${expenseId}`);
  return res.data;
}

export async function syncSupplierExpenses(): Promise<{
  synced_count: number;
  created_suppliers: number;
  message: string;
}> {
  const res = await api.post("/suppliers/sync-existing");
  return res.data;
}

export async function getSupplierAuditDuplicates(threshold: number = 0.75): Promise<SupplierDuplicateGroup[]> {
  const res = await api.get(`/suppliers/audit-duplicates?threshold=${threshold}`);
  return res.data;
}

export async function mergeSuppliers(
  targetSupplierId: number,
  sourceSupplierIds: number[]
): Promise<{
  success: boolean;
  target_supplier_id: number;
  target_supplier_name: string;
  merged_supplier_count: number;
  expenses_transferred: number;
}> {
  const res = await api.post("/suppliers/merge", {
    target_supplier_id: targetSupplierId,
    source_supplier_ids: sourceSupplierIds,
  });
  return res.data;
}

// ──────────────────────────────────────────────
// Master Data API (Metode Bayar, Kategori, Satuan)
// ──────────────────────────────────────────────

export async function getMasterData(type?: string): Promise<MasterDataOption[]> {
  const query = type ? `?type=${encodeURIComponent(type)}` : "";
  const res = await api.get(`/config/master-data${query}`);
  return res.data.items || [];
}

export async function createMasterData(payload: {
  type: string;
  name: string;
  description?: string;
  sort_order?: number;
  is_default?: boolean;
  account_code?: string | null;
  account_name?: string | null;
  account_group?: string | null;
  report_type?: string | null;
}): Promise<{ ok: boolean; item: MasterDataOption; message?: string }> {
  const res = await api.post("/config/master-data", payload);
  return res.data;
}

export async function updateMasterData(
  id: number,
  payload: {
    name?: string;
    description?: string;
    sort_order?: number;
    is_active?: boolean;
    is_default?: boolean;
    account_code?: string | null;
    account_name?: string | null;
    account_group?: string | null;
    report_type?: string | null;
  }
): Promise<{ ok: boolean; item: MasterDataOption; message?: string }> {
  const res = await api.put(`/config/master-data/${id}`, payload);
  return res.data;
}

export async function deleteMasterData(
  id: number,
  force: boolean = false
): Promise<{ ok: boolean; message: string }> {
  const query = force ? "?force=true" : "";
  const res = await api.delete(`/config/master-data/${id}${query}`);
  return res.data;
}

export async function resetMasterDataDefaults(
  type?: string
): Promise<{ ok: boolean; message: string; restored_count?: number }> {
  const res = await api.post("/config/master-data/reset-defaults", { type });
  return res.data;
}

// ──────────────────────────────────────────────
// Background Queue & Actions API
// ──────────────────────────────────────────────

export async function getBackgroundJobs(params?: {
  limit?: number;
  status?: string;
  job_type?: string;
}): Promise<BackgroundJob[]> {
  const query = new URLSearchParams();
  if (params?.limit) query.set("limit", String(params.limit));
  if (params?.status) query.set("status", params.status);
  if (params?.job_type) query.set("job_type", params.job_type);

  const queryStr = query.toString() ? `?${query.toString()}` : "";
  const res = await api.get(`/jobs${queryStr}`);
  return res.data;
}

export async function getBackgroundJob(jobId: string): Promise<BackgroundJob> {
  const res = await api.get(`/jobs/${jobId}`);
  return res.data;
}

export async function cancelBackgroundJob(jobId: string): Promise<{ ok: boolean; message: string }> {
  const res = await api.post(`/jobs/${jobId}/cancel`);
  return res.data;
}

export async function getMasterItemAuditDuplicates(params?: {
  min_score?: number;
  limit?: number;
  supplier?: string;
  supplier_id?: number;
  strict_supplier?: boolean;
}): Promise<MasterItemAuditResponse> {
  const query = new URLSearchParams();
  if (params?.min_score !== undefined) query.set("min_score", String(params.min_score));
  if (params?.limit !== undefined) query.set("limit", String(params.limit));
  if (params?.supplier) query.set("supplier", params.supplier);
  if (params?.supplier_id !== undefined) query.set("supplier_id", String(params.supplier_id));
  if (params?.strict_supplier !== undefined) query.set("strict_supplier", String(params.strict_supplier));
  const qStr = query.toString() ? `?${query.toString()}` : "";
  const res = await api.get(`/master-items/audit-duplicates${qStr}`);
  return res.data;
}

export async function mergeMasterItems(payload: MasterItemMergeRequest): Promise<MasterItemMergeResponse> {
  const res = await api.post("/master-items/merge", payload);
  return res.data;
}

export async function enqueueMasterItemAudit(params?: {
  min_score?: number;
  limit?: number;
  supplier?: string;
  supplier_id?: number;
  strict_supplier?: boolean;
}): Promise<BackgroundJob> {
  const res = await api.post("/jobs/audit/master-items", {
    min_score: params?.min_score ?? 0.7,
    limit: params?.limit ?? 150,
    supplier: params?.supplier,
    supplier_id: params?.supplier_id,
    strict_supplier: params?.strict_supplier ?? false,
  });
  return res.data;
}

export async function enqueueSupplierAudit(threshold: number = 0.75): Promise<BackgroundJob> {
  const res = await api.post("/jobs/audit/suppliers", { threshold });
  return res.data;
}

export async function enqueueExpenseAudit(params?: {
  min_similarity?: number;
  month?: number;
  year?: number;
  category?: string;
  limit?: number;
}): Promise<BackgroundJob> {
  const res = await api.post("/jobs/audit/expenses", {
    min_similarity: params?.min_similarity ?? 0.9,
    month: params?.month,
    year: params?.year,
    category: params?.category,
    limit: params?.limit ?? 150,
  });
  return res.data;
}

export async function enqueueMergeMasterItems(payload: MasterItemMergeRequest): Promise<BackgroundJob> {
  const res = await api.post("/jobs/merge/master-items", payload);
  return res.data;
}

export async function enqueueMergeSuppliers(
  targetId: number,
  sourceIds: number[]
): Promise<BackgroundJob> {
  const res = await api.post("/jobs/merge/suppliers", {
    target_id: targetId,
    source_ids: sourceIds,
  });
  return res.data;
}

export async function enqueueBatchMergeMasterItems(
  merges: Array<{
    target_item_id: number;
    source_item_ids: number[];
    custom_name?: string | null;
    custom_category?: string | null;
    custom_supplier?: string | null;
    merge_aliases?: boolean;
    update_expenses?: boolean;
  }>
): Promise<BackgroundJob> {
  const res = await api.post("/jobs/merge/batch-master-items", { merges });
  return res.data;
}

export async function getReimbursementSummary(params?: {
  month?: number | null;
  year?: number | null;
  userId?: number | null;
  includeOngkir?: boolean;
  talanganType?: "all" | "belanja" | "ongkir";
  startDate?: string | null;
  endDate?: string | null;
}): Promise<ReimbursementSummaryResponse> {
  const q = new URLSearchParams();
  if (params?.month) q.append("month", String(params.month));
  if (params?.year) q.append("year", String(params.year));
  if (params?.startDate) q.append("start_date", params.startDate);
  if (params?.endDate) q.append("end_date", params.endDate);
  if (params?.userId) q.append("user_id", String(params.userId));
  if (params?.includeOngkir) q.append("include_ongkir", "true");
  if (params?.talanganType) q.append("talangan_type", params.talanganType);
  const res = await api.get(`/expenses/reimbursements/summary?${q.toString()}`);
  return res.data;
}

export async function uploadTransferProof(
  file: File
): Promise<import("@/types").TransferProofInfo> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await api.post("/transfer-proofs", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data.proof;
}

export async function settleReimbursements(
  payload: import("@/types").ReimbursementSettlePayload
): Promise<{ ok: boolean; action: string; updated_count: number; updated_ids: number[] }> {
  const res = await api.post("/expenses/reimbursements/settle", payload);
  return res.data;
}

export async function updateReimbursementDetails(
  payload: Omit<import("@/types").ReimbursementSettlePayload, "action">
): Promise<{ ok: boolean; action: string; updated_count: number; updated_ids: number[] }> {
  const res = await api.put("/expenses/reimbursements/details", {
    ...payload,
    action: "update_details",
  });
  return res.data;
}

export async function getUnpaidSummary(params?: {
  month?: number | null;
  year?: number | null;
  supplierId?: number | null;
  startDate?: string | null;
  endDate?: string | null;
}): Promise<UnpaidSummaryResponse> {
  const q = new URLSearchParams();
  if (params?.month) q.append("month", String(params.month));
  if (params?.year) q.append("year", String(params.year));
  if (params?.supplierId) q.append("supplier_id", String(params.supplierId));
  if (params?.startDate) q.append("start_date", params.startDate);
  if (params?.endDate) q.append("end_date", params.endDate);
  const res = await api.get(`/expenses/unpaid/summary?${q.toString()}`);
  return res.data;
}

export async function settleUnpaidExpenses(payload: {
  expense_ids: number[];
  action?: "mark_paid" | "mark_unpaid";
  bank_account_id?: number | null;
  pay_method?: string | null;
  payment_date?: string | null;
  reference_no?: string | null;
  notes?: string | null;
}): Promise<{ ok: boolean; action: string; updated_count: number; updated_ids: number[] }> {
  const res = await api.post("/expenses/unpaid/settle", payload);
  return res.data;
}

export async function getExpensePayments(
  expenseId: number
): Promise<import("@/types").ExpensePayment[]> {
  const res = await api.get(`/expenses/${expenseId}/payments`);
  return res.data;
}

export async function recordExpensePayment(
  expenseId: number,
  payload: import("@/types").ExpensePaymentPayload
): Promise<Expense> {
  const res = await api.post(`/expenses/${expenseId}/payments`, payload);
  return res.data;
}

export async function recordInvoicePayment(
  payload: import("@/types").InvoicePaymentPayload
): Promise<Expense[]> {
  const res = await api.post("/expenses/unpaid/payment", payload);
  return res.data;
}

export async function getGroupedExpenses(params?: {
  page?: number;
  per_page?: number;
  category?: string;
  month?: number | null;
  month_end?: number | null;
  year?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  search?: string;
  status?: string;
  pay_method?: string;
  is_reimbursement?: boolean | null;
  user_id?: number | null;
  supplier_id?: number | null;
  supplier?: string;
  special_type?: string;
  reimbursed_status?: string;
  sort_by?: string;
  sort_order?: "asc" | "desc" | string;
  due_urgency?: "overdue" | "soon" | string;
  include_ongkir?: boolean;
  talangan_type?: string;
  review_status?: string;
}): Promise<ExpenseInvoiceListResponse> {
  const q = new URLSearchParams();
  if (params?.page) q.append("page", String(params.page));
  if (params?.per_page) q.append("per_page", String(params.per_page));
  if (params?.category) q.append("category", params.category);
  if (params?.month) q.append("month", String(params.month));
  if (params?.month_end) q.append("month_end", String(params.month_end));
  if (params?.year) q.append("year", String(params.year));
  if (params?.start_date) q.append("start_date", params.start_date);
  if (params?.end_date) q.append("end_date", params.end_date);
  if (params?.search?.trim()) q.append("search", params.search.trim());
  if (params?.status) q.append("status", params.status);
  if (params?.pay_method) q.append("pay_method", params.pay_method);
  if (params?.is_reimbursement !== undefined && params?.is_reimbursement !== null) {
    q.append("is_reimbursement", String(params.is_reimbursement));
  }
  if (params?.user_id !== undefined && params?.user_id !== null) {
    q.append("user_id", String(params.user_id));
  }
  if (params?.supplier_id !== undefined && params?.supplier_id !== null) {
    q.append("supplier_id", String(params.supplier_id));
  }
  if (params?.supplier) q.append("supplier", params.supplier);
  if (params?.special_type) q.append("special_type", params.special_type);
  if (params?.reimbursed_status) q.append("reimbursed_status", params.reimbursed_status);
  if (params?.sort_by) q.append("sort_by", params.sort_by);
  if (params?.sort_order) q.append("sort_order", params.sort_order);
  if (params?.due_urgency) q.append("due_urgency", params.due_urgency);
  if (params?.include_ongkir) q.append("include_ongkir", "true");
  if (params?.talangan_type) q.append("talangan_type", params.talangan_type);
  if (params?.review_status) q.append("review_status", params.review_status);
  const res = await api.get(`/expenses/grouped?${q.toString()}`);
  return res.data;
}

export async function deleteExpensePayment(
  expenseId: number,
  paymentId: number
): Promise<Expense> {
  const res = await api.delete(`/expenses/${expenseId}/payments/${paymentId}`);
  return res.data;
}

export async function getDataHygieneStats(): Promise<import("@/types").DataHygieneStats> {
  const res = await api.get("/expenses/data-hygiene");
  return res.data;
}

export async function runBulkDataClean(): Promise<import("@/types").BulkCleanResponse> {
  const res = await api.post("/expenses/bulk-clean");
  return res.data;
}

export async function checkInvoiceDuplicate(
  invoiceNumber: string,
  excludeId?: number
): Promise<{
  is_duplicate: boolean;
  invoice_number: string;
  existing_expense: {
    id: number;
    item_name: string;
    supplier: string;
    expense_date: string;
    total_price: number;
  } | null;
  message: string | null;
}> {
  if (!invoiceNumber || invoiceNumber.trim() === "-" || !invoiceNumber.trim()) {
    return { is_duplicate: false, invoice_number: "", existing_expense: null, message: null };
  }
  const q = new URLSearchParams({ invoice_number: invoiceNumber.trim() });
  if (excludeId) q.append("exclude_id", String(excludeId));
  const res = await api.get(`/expenses/check-invoice?${q.toString()}`);
  return res.data;
}

// ──────────────────────────────────────────────
// Purchase Requests (Request Belanja) API
// ──────────────────────────────────────────────

export async function getPurchaseRequests(params?: {
  status?: string;
  urgency?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<import("@/types").PurchaseRequestListResponse> {
  const query = new URLSearchParams();
  if (params?.status && params.status !== "ALL") query.append("status", params.status);
  if (params?.urgency && params.urgency !== "ALL") query.append("urgency", params.urgency);
  if (params?.search) query.append("search", params.search);
  if (params?.page) query.append("page", String(params.page));
  if (params?.limit) query.append("limit", String(params.limit));

  const res = await api.get(`/requests?${query.toString()}`);
  return res.data;
}

export async function getPurchaseRequestStats(): Promise<import("@/types").PurchaseRequestStats> {
  const res = await api.get("/requests/stats");
  return res.data;
}

export async function getPurchaseRequestDetail(id: number): Promise<import("@/types").PurchaseRequest> {
  const res = await api.get(`/requests/${id}`);
  return res.data;
}

export async function createPurchaseRequest(
  data: import("@/types").PurchaseRequestFormData
): Promise<import("@/types").PurchaseRequest> {
  const res = await api.post("/requests", data);
  return res.data;
}

export async function updatePurchaseRequest(
  id: number,
  data: Partial<import("@/types").PurchaseRequestFormData>
): Promise<import("@/types").PurchaseRequest> {
  const res = await api.patch(`/requests/${id}`, data);
  return res.data;
}

export async function submitPurchaseRequest(
  id: number
): Promise<import("@/types").PurchaseRequest> {
  const res = await api.post(`/requests/${id}/submit`);
  return res.data;
}

export async function approvePurchaseRequest(
  id: number
): Promise<import("@/types").PurchaseRequest> {
  const res = await api.post(`/requests/${id}/approve`);
  return res.data;
}

export async function rejectPurchaseRequest(
  id: number,
  reason: string = "Ditolak oleh admin"
): Promise<import("@/types").PurchaseRequest> {
  const res = await api.post(`/requests/${id}/reject`, { reason });
  return res.data;
}

export async function fulfillPurchaseRequest(
  id: number,
  expenseId?: number
): Promise<import("@/types").PurchaseRequest> {
  const query = expenseId ? `?expense_id=${expenseId}` : "";
  const res = await api.post(`/requests/${id}/fulfill${query}`);
  return res.data;
}

export async function deletePurchaseRequest(id: number): Promise<void> {
  await api.delete(`/requests/${id}`);
}

export async function getPurchasingOrders(): Promise<import("@/types").PurchasingSupplierGroup[]> {
  const res = await api.get("/requests/purchasing/orders");
  return res.data;
}

export async function getPurchasingSupplierOptions(
  itemId: number
): Promise<import("@/types").PurchasingSupplierOptionsResponse> {
  const res = await api.get(`/requests/purchasing/items/${itemId}/supplier-options`);
  return res.data;
}

export async function assignPurchasingSupplier(
  itemId: number,
  data: { supplier_id?: number | null; supplier_name?: string; estimated_price?: number }
): Promise<import("@/types").PurchaseRequestItem> {
  const res = await api.post(`/requests/purchasing/items/${itemId}/assign-supplier`, data);
  return res.data;
}

export async function addPurchasingItem(
  data: import("@/types").PurchasingItemCreateInput
): Promise<import("@/types").PurchaseRequestItem> {
  const res = await api.post("/requests/purchasing/items", data);
  return res.data;
}

export async function addPurchasingItemsBatch(
  data: import("@/types").PurchasingBatchItemCreateInput
): Promise<import("@/types").PurchaseRequestItem[]> {
  const res = await api.post("/requests/purchasing/items/batch", data);
  return res.data;
}

export async function updatePurchasingItem(
  itemId: number,
  data: import("@/types").PurchasingItemUpdateInput
): Promise<import("@/types").PurchaseRequestItem> {
  const res = await api.patch(`/requests/purchasing/items/${itemId}`, data);
  return res.data;
}

export async function cancelPurchasingItem(
  itemId: number,
  reason: string
): Promise<import("@/types").PurchaseRequestItem> {
  const res = await api.post(`/requests/purchasing/items/${itemId}/cancel`, { reason });
  return res.data;
}

export async function generatePurchasingWhatsApp(data: {
  supplier_name: string;
  item_ids: number[];
  custom_notes?: string;
}): Promise<{ ok: boolean; text: string }> {
  const res = await api.post("/requests/purchasing/generate-whatsapp", data);
  return res.data;
}

export async function markPurchasingOrdered(
  itemIds: number[]
): Promise<{ ok: boolean; updated_count: number }> {
  const res = await api.post("/requests/purchasing/mark-ordered", { item_ids: itemIds });
  return res.data;
}

export async function scanPurchasingInvoice(
  file: File,
  itemIds: number[],
  supplierName?: string
): Promise<import("@/types").PurchasingInvoiceScanResponse> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("item_ids", JSON.stringify(itemIds));
  if (supplierName && supplierName !== "Belum Ditentukan" && supplierName !== "-") {
    formData.append("supplier_name", supplierName);
  }
  const res = await api.post("/requests/purchasing/scan-invoice", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data;
}

export async function confirmPurchasingOrderWithInvoice(
  payload: import("@/types").PurchasingConfirmOrderInvoiceInput
): Promise<import("@/types").PurchasingConfirmOrderInvoiceResponse> {
  const res = await api.post("/requests/purchasing/confirm-order-with-invoice", payload);
  return res.data;
}

export async function getWarehouseIncoming(search?: string): Promise<import("@/types").PurchaseRequestItem[]> {
  const q = search ? `?search=${encodeURIComponent(search)}` : "";
  const res = await api.get(`/requests/warehouse/incoming${q}`);
  return res.data;
}

export async function receiveWarehouseItem(
  itemId: number,
  data: import("@/types").WarehouseReceiveItemInput
): Promise<import("@/types").PurchaseRequestItem> {
  const res = await api.post(`/requests/warehouse/items/${itemId}/receive`, data);
  return res.data;
}

// ── Rekening Setup (Bank Accounts) ────────────────────────────────────────────
export async function getBankAccounts(
  activeOnly = false
): Promise<import("@/types").BankAccount[]> {
  const res = await api.get(`/bank-accounts?active_only=${activeOnly}`);
  return res.data.accounts;
}

export async function createBankAccount(
  data: Partial<import("@/types").BankAccount>
): Promise<import("@/types").BankAccount> {
  const res = await api.post("/bank-accounts", data);
  return res.data.account;
}

export async function updateBankAccount(
  id: number,
  data: Partial<import("@/types").BankAccount>
): Promise<import("@/types").BankAccount> {
  const res = await api.put(`/bank-accounts/${id}`, data);
  return res.data.account;
}

export async function deleteBankAccount(id: number): Promise<void> {
  await api.delete(`/bank-accounts/${id}`);
}

// ── Daftar Transaksi Masuk ────────────────────────────────────────────────────
export async function getIncomingTransactions(params: {
  start_date?: string;
  end_date?: string;
  order_type?: string;
  payment_method?: string;
  status?: string;
  bank_account_id?: number;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  transactions: import("@/types").IncomingTransaction[];
  total_count: number;
  summary: import("@/types").IncomingTransactionsSummary;
  facets: { order_types: string[]; payment_methods: string[] };
}> {
  const res = await api.get("/incoming-transactions", { params });
  return res.data;
}

export async function createManualIncomingTransaction(
  data: import("@/types").ManualIncomingTxFormData
): Promise<import("@/types").IncomingTransaction> {
  const res = await api.post("/incoming-transactions", data);
  return res.data.transaction;
}

export async function updateIncomingTransaction(
  txId: number,
  data: Partial<import("@/types").ManualIncomingTxFormData>
): Promise<import("@/types").IncomingTransaction> {
  const res = await api.put(`/incoming-transactions/${txId}`, data);
  return res.data.transaction;
}

export async function reassignIncomingTxBankAccount(
  txId: number,
  bankAccountId: number | null
): Promise<import("@/types").IncomingTransaction> {
  const res = await api.patch(`/incoming-transactions/${txId}/bank-account`, {
    bank_account_id: bankAccountId,
  });
  return res.data.transaction;
}

export async function previewAiIncomingBankMapping(params: {
  start_date?: string;
  end_date?: string;
  order_type?: string;
  payment_method?: string;
  status?: string;
  search?: string;
  scope?: import("@/types").AiAccountMappingScope;
}): Promise<import("@/types").AiBankAccountMappingPreview> {
  const res = await api.post("/incoming-transactions/ai-map-accounts/preview", params);
  return res.data;
}

export async function applyAiIncomingBankMapping(params: {
  start_date?: string;
  end_date?: string;
  order_type?: string;
  payment_method?: string;
  status?: string;
  search?: string;
  scope: import("@/types").AiAccountMappingScope;
  mappings: Array<{
    order_type: string;
    payment_method: string;
    bank_account_id: number;
  }>;
  save_channel_mappings?: boolean;
}): Promise<import("@/types").AiBankAccountMappingApplyResult> {
  const res = await api.post("/incoming-transactions/ai-map-accounts/apply", params);
  return res.data;
}

export async function auditIncomingDuplicateTransactions(params?: {
  start_date?: string;
  end_date?: string;
  order_type?: string;
  payment_method?: string;
  status?: string;
  search?: string;
  include_medium?: boolean;
}): Promise<import("@/types").IncomingDuplicatesAuditResult> {
  const res = await api.get("/incoming-transactions/audit-duplicates", { params });
  return res.data;
}

export async function deleteIncomingDuplicateTransactions(params: {
  transaction_ids: number[];
  allow_reconciled?: boolean;
}): Promise<import("@/types").DeleteIncomingDuplicatesResult> {
  const res = await api.post("/incoming-transactions/audit-duplicates/delete", params);
  return res.data;
}

export async function deleteIncomingTransaction(txId: number): Promise<void> {
  await api.delete(`/incoming-transactions/${txId}`);
}

export async function previewSalesImport(
  file: File,
  sourceType = "auto",
  overrides?: Record<string, import("@/types").SalesImportRowOverride>
): Promise<import("@/types").SalesImportPreview> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("source_type", sourceType);
  if (overrides && Object.keys(overrides).length > 0) {
    formData.append("overrides_json", JSON.stringify(overrides));
  }
  const res = await api.post("/incoming-transactions/import/preview", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data.preview;
}

export async function commitSalesImport(
  file: File,
  sourceType = "auto",
  skipDuplicates = true,
  includeVoid = true,
  overrides?: Record<string, import("@/types").SalesImportRowOverride>
): Promise<{
  inserted_paid: number;
  inserted_void: number;
  duplicate_count: number;
  skipped_count: number;
  excluded_count?: number;
}> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("source_type", sourceType);
  formData.append("skip_duplicates", String(skipDuplicates));
  formData.append("include_void", String(includeVoid));
  if (overrides && Object.keys(overrides).length > 0) {
    formData.append("overrides_json", JSON.stringify(overrides));
  }
  const res = await api.post("/incoming-transactions/import/commit", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data.result;
}

export async function getIncomingAnalytics(params?: {
  start_date?: string;
  end_date?: string;
  order_type?: string;
  top_limit?: number;
}): Promise<import("@/types").IncomingAnalytics> {
  const res = await api.get("/incoming-transactions/analytics", { params });
  return res.data.analytics;
}

// ── Transfer Antar Rekening ───────────────────────────────────────────────────
export async function getBankTransfers(params?: {
  start_date?: string;
  end_date?: string;
  account_id?: number;
}): Promise<import("@/types").BankTransfer[]> {
  const res = await api.get("/bank-transfers", { params });
  return res.data.transfers;
}

export async function createBankTransfer(data: {
  transfer_date?: string;
  transferred_at?: string;
  from_account_id: number;
  to_account_id: number;
  amount: number;
  admin_fee?: number;
  transfer_type: "setor_tunai" | "pencairan_platform" | "antar_rekening";
  reference_no?: string;
  transferred_by?: string;
  proof_url?: string;
  proof_name?: string;
  notes?: string;
}): Promise<import("@/types").BankTransfer> {
  const res = await api.post("/bank-transfers", data);
  return res.data.transfer;
}

export async function updateBankTransfer(
  id: number,
  data: {
    transfer_date?: string;
    transferred_at?: string;
    from_account_id?: number;
    to_account_id?: number;
    amount?: number;
    admin_fee?: number;
    transfer_type?: "setor_tunai" | "pencairan_platform" | "antar_rekening";
    reference_no?: string;
    transferred_by?: string;
    proof_url?: string;
    proof_name?: string;
    notes?: string;
  }
): Promise<import("@/types").BankTransfer> {
  const res = await api.put(`/bank-transfers/${id}`, data);
  return res.data.transfer;
}

export async function getBankTransferLogs(params?: {
  limit?: number;
}): Promise<import("@/types").ExpenseLog[]> {
  const res = await api.get("/bank-transfers/logs", { params });
  return res.data;
}

export async function getSingleBankTransferLogs(
  transferId: number
): Promise<import("@/types").ExpenseLog[]> {
  const res = await api.get(`/bank-transfers/${transferId}/logs`);
  return res.data;
}

export async function deleteBankTransfer(id: number): Promise<void> {
  await api.delete(`/bank-transfers/${id}`);
}

// ── Rekonsiliasi Settlement & Mutasi Bank ─────────────────────────────────────
export async function previewReconciliation(
  file: File,
  mode: "mutasi_bank" | "settlement_platform",
  bankAccountId?: number | null
): Promise<import("@/types").ReconciliationPreview> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("mode", mode);
  if (bankAccountId) formData.append("bank_account_id", String(bankAccountId));
  const res = await api.post("/reconciliation/preview", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data.preview;
}

export async function applyReconciliation(payload: {
  incoming_matches: any[];
  expense_matches: any[];
}): Promise<{ reconciled_incoming: number; reconciled_expenses: number }> {
  const res = await api.post("/reconciliation/apply", payload);
  return res.data.result;
}

// ── Database Menu / Produk & HPP / Food Cost ──────────────────────────────────
export async function getMenus(params?: {
  search?: string;
  category?: string;
  hpp_status?: string;
  item_type?: string;
  sellable_only?: boolean;
  active_only?: boolean;
  anonymize?: boolean;
}): Promise<import("@/types").MenuListResponse> {
  const res = await api.get("/menus", { params });
  return res.data;
}

export async function getMenuDetail(
  menuId: number,
  anonymize = false
): Promise<import("@/types").MenuProduct> {
  const res = await api.get(`/menus/${menuId}`, { params: { anonymize } });
  return res.data.item;
}

export async function createMenu(
  payload: import("@/types").MenuProductPayload
): Promise<import("@/types").MenuProduct> {
  const res = await api.post("/menus", payload);
  return res.data.item;
}

export async function updateMenu(
  menuId: number,
  payload: Partial<import("@/types").MenuProductPayload>
): Promise<import("@/types").MenuProduct> {
  const res = await api.put(`/menus/${menuId}`, payload);
  return res.data.item;
}

export async function deleteMenu(menuId: number): Promise<void> {
  await api.delete(`/menus/${menuId}`);
}

export async function getMenuUsages(
  menuId: number,
  anonymize = false
): Promise<{
  ok: boolean;
  menu_id: number;
  count: number;
  usages: import("@/types").MenuUsageItem[];
}> {
  const res = await api.get(`/menus/${menuId}/usages`, { params: { anonymize } });
  return res.data;
}

export async function cloneMenu(
  menuId: number,
  payload: {
    new_name: string;
    scale_factor?: number;
    scale_packaging?: boolean;
    item_type?: import("@/types").MenuItemType;
  }
): Promise<import("@/types").MenuProduct> {
  const res = await api.post(`/menus/${menuId}/clone`, payload);
  return res.data.item;
}

export async function simulateMenuPriceImpact(
  adjustments: import("@/types").PriceAdjustmentInput[]
): Promise<import("@/types").PriceSimulationResponse> {
  const res = await api.post("/menus/simulate-price-impact", { adjustments });
  return res.data;
}

export async function getMenuPricingChannels(): Promise<{
  ok: boolean;
  channels: import("@/types").PricingChannelConfig[];
}> {
  const res = await api.get("/menus/pricing-channels");
  return res.data;
}

export async function updateMenuPricingChannels(
  channels: import("@/types").PricingChannelConfig[]
): Promise<{
  ok: boolean;
  channels: import("@/types").PricingChannelConfig[];
}> {
  const res = await api.put("/menus/pricing-channels", { channels });
  return res.data;
}

export async function importMenusFromPos(): Promise<{
  ok: boolean;
  added: number;
  skipped: number;
  total_pos_products: number;
}> {
  const res = await api.post("/menus/import-from-pos");
  return res.data;
}

export async function importMenusCsv(
  file: File,
  updateExisting = true
): Promise<{ ok: boolean; added: number; updated: number; skipped: number }> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("update_existing", String(updateExisting));
  const res = await api.post("/menus/import-csv", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data;
}

export async function anonymizeAllMenus(
  prefix = "MENU",
  preserveCustom = false
): Promise<{ ok: boolean; updated_count: number }> {
  const res = await api.post("/menus/anonymize-all", {
    prefix,
    preserve_custom: preserveCustom,
  });
  return res.data;
}

export async function downloadMenusCsv(params?: {
  search?: string;
  category?: string;
  hpp_status?: string;
  item_type?: string;
  sellable_only?: boolean;
  active_only?: boolean;
  anonymize?: boolean;
}): Promise<void> {
  const res = await api.get("/menus/export", {
    params,
    responseType: "blob",
  });
  const blob = new Blob([res.data], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = params?.anonymize ? "database_menu_hpp_anonim.csv" : "database_menu_hpp.csv";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function downloadMenusTemplateCsv(): Promise<void> {
  const res = await api.get("/menus/template-csv", { responseType: "blob" });
  const blob = new Blob([res.data], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "template_import_menu_hpp.csv";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function getMenusJsonPayload(params?: {
  search?: string;
  category?: string;
  hpp_status?: string;
  item_type?: string;
  sellable_only?: boolean;
  active_only?: boolean;
  anonymize?: boolean;
}): Promise<any> {
  const res = await api.get("/menus/export-json", {
    params: { ...params, download: false },
  });
  return res.data;
}

export async function downloadMenusJson(params?: {
  search?: string;
  category?: string;
  hpp_status?: string;
  item_type?: string;
  sellable_only?: boolean;
  active_only?: boolean;
  anonymize?: boolean;
}): Promise<void> {
  const res = await api.get("/menus/export-json", {
    params: { ...params, download: true },
    responseType: "blob",
  });
  const blob = new Blob([res.data], { type: "application/json;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = params?.anonymize ? "database_menu_hpp_anonim.json" : "database_menu_hpp.json";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function bulkUpdateMenus(
  updates: Array<{
    id: number;
    selling_price?: number;
    hpp_manual?: number;
    hpp_mode?: import("@/types").MenuHppMode;
    is_active?: boolean;
  }>
): Promise<{ ok: boolean; updated_count: number }> {
  const res = await api.patch("/menus/bulk-update", { updates });
  return res.data;
}

export async function getMenuConversionHint(params: {
  masterItemId?: number | null;
  subMenuId?: number | null;
  recipeUnit: string;
}): Promise<{ yield_factor: number; reason: string }> {
  const res = await api.get("/menus/conversion-hint", {
    params: {
      master_item_id: params.masterItemId ?? undefined,
      sub_menu_id: params.subMenuId ?? undefined,
      recipe_unit: params.recipeUnit,
    },
  });
  return res.data;
}

export async function setMenuAnonymizeLock(
  locked: boolean
): Promise<{ ok: boolean; anonymize_locked: boolean }> {
  const res = await api.post("/menus/anonymize-lock", { locked });
  return res.data;
}

export async function createMenuShareToken(
  expireHours = 24
): Promise<{ ok: boolean; token: string; expire_hours: number; share_path: string; api_path: string }> {
  const res = await api.post("/menus/share-token", { expire_hours: expireHours });
  return res.data;
}

export async function getSharedAnonymousMenus(
  token: string,
  params?: { search?: string; category?: string; hpp_status?: string; item_type?: string }
): Promise<import("@/types").MenuListResponse> {
  const res = await api.get(`/menus/shared/${encodeURIComponent(token)}`, { params });
  return res.data;
}

// ──────────────────────────────────────────────
// Migrasi Ongkir & Inventaris Aset Tetap (SAK EMKM)
// ──────────────────────────────────────────────

export async function migrateLegacyOngkir(dryRun = false): Promise<{
  ok: boolean;
  dry_run: boolean;
  migrated_count: number;
  reclassified_from_operasional: number;
  created_couriers: number;
  message: string;
}> {
  const res = await api.post(`/suppliers/migrate-ongkir?dry_run=${dryRun}`);
  return res.data;
}

export async function getAssets(params?: {
  search?: string;
  status?: string;
  capitalization_status?: string;
  asset_group?: string;
  location?: string;
  as_of_year?: number;
  as_of_month?: number;
}): Promise<import("@/types").AssetListResponse> {
  const res = await api.get("/assets", { params });
  return res.data;
}

export async function getAssetDetail(
  assetId: number
): Promise<{ ok: boolean; asset: import("@/types").FixedAsset }> {
  const res = await api.get(`/assets/${assetId}`);
  return res.data;
}

export async function getAssetByQrToken(
  qrToken: string
): Promise<{ ok: boolean; asset: import("@/types").FixedAsset }> {
  const res = await api.get(`/assets/label/${encodeURIComponent(qrToken)}`);
  return res.data;
}

export async function createAsset(
  payload: Partial<import("@/types").FixedAsset> & { split_units?: boolean }
): Promise<{
  ok: boolean;
  asset: import("@/types").FixedAsset;
  assets?: import("@/types").FixedAsset[];
  created_count?: number;
}> {
  const res = await api.post("/assets", payload);
  return res.data;
}

export async function updateAsset(
  assetId: number,
  payload: Partial<import("@/types").FixedAsset>
): Promise<{ ok: boolean; asset: import("@/types").FixedAsset }> {
  const res = await api.put(`/assets/${assetId}`, payload);
  return res.data;
}

export async function disposeAsset(
  assetId: number,
  payload: {
    disposed_at: string;
    disposal_type: string;
    disposal_proceeds?: number;
    disposal_notes?: string;
  }
): Promise<{ ok: boolean; asset: import("@/types").FixedAsset }> {
  const res = await api.post(`/assets/${assetId}/dispose`, payload);
  return res.data;
}

export async function addAssetMaintenance(
  assetId: number,
  payload: {
    maintenance_date: string;
    maintenance_type: string;
    vendor_name?: string;
    cost?: number;
    description: string;
    next_service_date?: string | null;
    service_warranty_until?: string | null;
    performed_by?: string;
    create_expense?: boolean;
    pay_method?: string;
  }
): Promise<{ ok: boolean; maintenance_id: number; asset: import("@/types").FixedAsset }> {
  const res = await api.post(`/assets/${assetId}/maintenances`, payload);
  return res.data;
}

export async function syncExistingAssets(): Promise<{
  ok: boolean;
  synced_expenses: number;
  created_assets: number;
  message: string;
}> {
  const res = await api.post("/assets/sync-existing");
  return res.data;
}

export async function reanalyzeAssets(payload?: {
  asset_capitalization_threshold?: number;
  asset_default_useful_life_months?: number;
}): Promise<import("@/types").AssetReanalyzeResult> {
  const res = await api.post("/assets/reanalyze", payload || {});
  return res.data;
}

// ──────────────────────────────────────────────
// Bulk Form & Import CSV Template (Asset, Supplier, Item, Menu)
// ──────────────────────────────────────────────

async function triggerCsvDownload(endpoint: string, filename: string): Promise<void> {
  const res = await api.get(endpoint, { responseType: "blob" });
  const blob = new Blob([res.data], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function downloadAssetCsvTemplate(): Promise<void> {
  return triggerCsvDownload("/assets/template-csv", "template_import_aset.csv");
}

export async function bulkCreateAssets(
  items: Array<Partial<import("@/types").FixedAsset>>
): Promise<{ ok: boolean; added: number; skipped: number; errors?: string[]; message: string }> {
  const res = await api.post("/assets/bulk", { items });
  return res.data;
}

export async function importAssetsCsv(
  file: File
): Promise<{ ok: boolean; added: number; skipped: number; errors?: string[]; message: string }> {
  const form = new FormData();
  form.append("file", file);
  const res = await api.post("/assets/import-csv", form, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data;
}

export async function downloadSupplierCsvTemplate(): Promise<void> {
  return triggerCsvDownload("/suppliers/template-csv", "template_import_supplier.csv");
}

export async function bulkCreateSuppliers(
  items: SupplierFormData[],
  updateExisting = true
): Promise<{ ok: boolean; added: number; updated: number; skipped: number; message: string }> {
  const res = await api.post("/suppliers/bulk", { items, update_existing: updateExisting });
  return res.data;
}

export async function importSuppliersCsv(
  file: File,
  updateExisting = true
): Promise<{ ok: boolean; added: number; updated: number; skipped: number; message: string }> {
  const form = new FormData();
  form.append("file", file);
  form.append("update_existing", String(updateExisting));
  const res = await api.post("/suppliers/import-csv", form, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data;
}

export async function downloadMasterItemCsvTemplate(): Promise<void> {
  return triggerCsvDownload("/master-items/template-csv", "template_import_master_item.csv");
}

export async function bulkCreateMasterItemsStructured(
  items: Array<{
    item_name: string;
    category: string;
    default_supplier?: string;
    aliases?: string;
    satuan_beli?: string;
    tipe_satuan?: string;
    isi_paket?: string;
    satuan_ecer?: string;
    satuan_resep?: string | null;
    konversi_resep?: number | null;
  }>,
  defaultCategory = "Bahan Kue",
  updateExisting = true
): Promise<{ ok: boolean; added: number; updated: number; skipped: number; message?: string }> {
  const res = await api.post("/master-items/bulk", {
    items,
    default_category: defaultCategory,
    update_existing: updateExisting,
  });
  return res.data;
}

export async function autoFillMasterRecipeUnits(): Promise<{
  ok: boolean;
  updated: number;
  skipped: number;
  total: number;
  message: string;
}> {
  const res = await api.post("/master-items/auto-fill-recipe-units");
  return res.data;
}

export async function importMasterItemsCsv(
  file: File,
  defaultCategory = "Bahan Kue",
  updateExisting = true
): Promise<{ ok: boolean; added: number; updated: number; skipped: number; message: string }> {
  const form = new FormData();
  form.append("file", file);
  form.append("default_category", defaultCategory);
  form.append("update_existing", String(updateExisting));
  const res = await api.post("/master-items/import-csv", form, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data;
}

export async function bulkCreateMenus(
  items: import("@/types").MenuProductPayload[],
  updateExisting = true
): Promise<{ ok: boolean; added: number; updated: number; skipped: number; message: string }> {
  const res = await api.post("/menus/bulk", { items, update_existing: updateExisting });
  return res.data;
}

export async function downloadIncomingTxTemplateCsv(): Promise<void> {
  return triggerCsvDownload(
    "/incoming-transactions/template-csv",
    "Transaction Import.csv"
  );
}

export async function exportIncomingTransactionsCsv(params?: {
  start_date?: string;
  end_date?: string;
  order_type?: string;
  payment_method?: string;
  status?: string;
  bank_account_id?: number;
  search?: string;
}): Promise<void> {
  const searchParams = new URLSearchParams();
  if (params?.start_date) searchParams.set("start_date", params.start_date);
  if (params?.end_date) searchParams.set("end_date", params.end_date);
  if (params?.order_type && params.order_type !== "all") searchParams.set("order_type", params.order_type);
  if (params?.payment_method && params.payment_method !== "all") searchParams.set("payment_method", params.payment_method);
  if (params?.status && params.status !== "all") searchParams.set("status", params.status);
  if (params?.bank_account_id !== undefined && params.bank_account_id !== null) {
    searchParams.set("bank_account_id", String(params.bank_account_id));
  }
  if (params?.search) searchParams.set("search", params.search);

  const qs = searchParams.toString();
  const endpoint = qs ? `/incoming-transactions/export?${qs}` : "/incoming-transactions/export";
  const today = new Date().toISOString().split("T")[0];
  return triggerCsvDownload(endpoint, `transaksi_masuk_${today}.csv`);
}

export async function bulkCreateIncomingTransactions(
  items: import("@/types").BulkIncomingTxRow[],
  updateExisting = true
): Promise<{ ok: boolean; added: number; updated: number; skipped: number; message: string }> {
  const res = await api.post("/incoming-transactions/bulk", {
    items,
    update_existing: updateExisting,
  });
  return res.data;
}

export async function importIncomingTransactionsCsv(
  file: File,
  updateExisting = true
): Promise<{
  ok: boolean;
  added: number;
  updated: number;
  skipped: number;
  message: string;
  audit?: SalesImportAuditSummary;
}> {
  const form = new FormData();
  form.append("file", file);
  form.append("update_existing", String(updateExisting));
  const res = await api.post("/incoming-transactions/import-csv", form, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return res.data;
}

export async function getDailyCashflow(params?: {
  month?: number;
  monthEnd?: number;
  year?: number;
  startDate?: string;
  endDate?: string;
  bankAccountId?: number;
}): Promise<DailyCashflowResponse> {
  const q = new URLSearchParams();
  if (params?.month) q.append("month", String(params.month));
  if (params?.monthEnd) q.append("month_end", String(params.monthEnd));
  if (params?.year) q.append("year", String(params.year));
  if (params?.startDate) q.append("start_date", params.startDate);
  if (params?.endDate) q.append("end_date", params.endDate);
  if (params?.bankAccountId) q.append("bank_account_id", String(params.bankAccountId));
  const res = await api.get(`/reports/cashflow?${q.toString()}`);
  return res.data;
}

export async function exportDailyCashflowCsv(params?: {
  month?: number;
  monthEnd?: number;
  year?: number;
  startDate?: string;
  endDate?: string;
  bankAccountId?: number;
}): Promise<void> {
  const q = new URLSearchParams();
  if (params?.month) q.append("month", String(params.month));
  if (params?.monthEnd) q.append("month_end", String(params.monthEnd));
  if (params?.year) q.append("year", String(params.year));
  if (params?.startDate) q.append("start_date", params.startDate);
  if (params?.endDate) q.append("end_date", params.endDate);
  if (params?.bankAccountId) q.append("bank_account_id", String(params.bankAccountId));
  const endpoint = `/reports/cashflow/export?${q.toString()}`;
  const filename = params?.month && params?.year
    ? `cashflow_harian_${params.year}_${String(params.month).padStart(2, "0")}.csv`
    : `cashflow_harian_${new Date().toISOString().slice(0, 10)}.csv`;
  return triggerCsvDownload(endpoint, filename);
}

// ── Laporan Umum (General Reports) API ───────────────────────────────────────

export interface GeneralReportQueryParams {
  month?: number;
  monthEnd?: number;
  year?: number;
  startDate?: string;
  endDate?: string;
}

function buildGeneralReportQuery(params?: GeneralReportQueryParams): string {
  const q = new URLSearchParams();
  if (params?.month) q.append("month", String(params.month));
  if (params?.monthEnd) q.append("month_end", String(params.monthEnd));
  if (params?.year) q.append("year", String(params.year));
  if (params?.startDate) q.append("start_date", params.startDate);
  if (params?.endDate) q.append("end_date", params.endDate);
  return q.toString();
}

function buildGeneralCsvFilename(prefix: string, params?: GeneralReportQueryParams): string {
  if (params?.startDate && params?.endDate) {
    return `${prefix}_${params.startDate}_${params.endDate}.csv`;
  }
  if (params?.month && params?.year) {
    return `${prefix}_${params.year}_${String(params.month).padStart(2, "0")}.csv`;
  }
  return `${prefix}_${new Date().toISOString().slice(0, 10)}.csv`;
}

export async function getMaterialsReport(params?: GeneralReportQueryParams): Promise<MaterialsReportResponse> {
  const qs = buildGeneralReportQuery(params);
  const res = await api.get(`/reports/general/materials${qs ? `?${qs}` : ""}`);
  return res.data;
}

export async function exportMaterialsCsv(params?: GeneralReportQueryParams): Promise<void> {
  const qs = buildGeneralReportQuery(params);
  return triggerCsvDownload(
    `/reports/general/materials/export${qs ? `?${qs}` : ""}`,
    buildGeneralCsvFilename("laporan_bahan", params)
  );
}

export async function getShippingReport(params?: GeneralReportQueryParams): Promise<ShippingReportResponse> {
  const qs = buildGeneralReportQuery(params);
  const res = await api.get(`/reports/general/shipping${qs ? `?${qs}` : ""}`);
  return res.data;
}

export async function exportShippingCsv(params?: GeneralReportQueryParams): Promise<void> {
  const qs = buildGeneralReportQuery(params);
  return triggerCsvDownload(
    `/reports/general/shipping/export${qs ? `?${qs}` : ""}`,
    buildGeneralCsvFilename("laporan_ongkir", params)
  );
}

export async function getSalesReport(params?: GeneralReportQueryParams): Promise<SalesReportResponse> {
  const qs = buildGeneralReportQuery(params);
  const res = await api.get(`/reports/general/sales${qs ? `?${qs}` : ""}`);
  return res.data;
}

export async function exportSalesCsv(params?: GeneralReportQueryParams): Promise<void> {
  const qs = buildGeneralReportQuery(params);
  return triggerCsvDownload(
    `/reports/general/sales/export${qs ? `?${qs}` : ""}`,
    buildGeneralCsvFilename("laporan_omset", params)
  );
}

export async function getHppReport(params?: GeneralReportQueryParams): Promise<HppReportResponse> {
  const qs = buildGeneralReportQuery(params);
  const res = await api.get(`/reports/general/hpp${qs ? `?${qs}` : ""}`);
  return res.data;
}

export async function exportHppCsv(params?: GeneralReportQueryParams): Promise<void> {
  const qs = buildGeneralReportQuery(params);
  return triggerCsvDownload(
    `/reports/general/hpp/export${qs ? `?${qs}` : ""}`,
    buildGeneralCsvFilename("laporan_hpp", params)
  );
}

// ─────────────────────────────────────────────────────────────
// Transaksi Akuntansi Lanjutan & Governance APIs (Step 8)
// ─────────────────────────────────────────────────────────────

export async function getAccountingPeriodLocks(): Promise<import("@/types").AccountingPeriodLock[]> {
  const res = await api.get("/accounting/period-locks");
  return res.data.locks || [];
}

export async function checkAccountingPeriodLock(params: {
  year?: number;
  month?: number;
  target_date?: string;
}): Promise<{ ok: boolean; period_year: number; period_month: number; is_locked: boolean }> {
  const q = new URLSearchParams();
  if (params.year !== undefined) q.set("year", String(params.year));
  if (params.month !== undefined) q.set("month", String(params.month));
  if (params.target_date) q.set("target_date", params.target_date);
  const res = await api.get(`/accounting/period-locks/check?${q.toString()}`);
  return res.data;
}

export async function lockAccountingPeriod(payload: {
  period_year: number;
  period_month: number;
  notes?: string;
}): Promise<import("@/types").AccountingPeriodLock> {
  const res = await api.post("/accounting/period-locks/lock", payload);
  return res.data.lock;
}

export async function unlockAccountingPeriod(payload: {
  period_year: number;
  period_month: number;
  notes?: string;
}): Promise<import("@/types").AccountingPeriodLock> {
  const res = await api.post("/accounting/period-locks/unlock", payload);
  return res.data.lock;
}

export async function getAccountingEntries(params?: {
  entry_type?: string;
  start_date?: string;
  end_date?: string;
  bank_account_id?: number;
}): Promise<import("@/types").AccountingEntry[]> {
  const q = new URLSearchParams();
  if (params?.entry_type && params.entry_type !== "ALL") q.set("entry_type", params.entry_type);
  if (params?.start_date) q.set("start_date", params.start_date);
  if (params?.end_date) q.set("end_date", params.end_date);
  if (params?.bank_account_id !== undefined) q.set("bank_account_id", String(params.bank_account_id));
  const res = await api.get(`/accounting-entries${q.toString() ? `?${q.toString()}` : ""}`);
  return res.data.entries || [];
}

export async function createAccountingEntry(payload: Record<string, any>): Promise<import("@/types").AccountingEntry> {
  const res = await api.post("/accounting-entries", payload);
  return res.data.entry;
}

export async function updateAccountingEntry(id: number, payload: Record<string, any>): Promise<import("@/types").AccountingEntry> {
  const res = await api.put(`/accounting-entries/${id}`, payload);
  return res.data.entry;
}

export async function deleteAccountingEntry(id: number): Promise<void> {
  await api.delete(`/accounting-entries/${id}`);
}

export async function getLoans(statusFilter?: string): Promise<import("@/types").LoanFacility[]> {
  const qs = statusFilter && statusFilter !== "all" ? `?status=${encodeURIComponent(statusFilter)}` : "";
  const res = await api.get(`/loans${qs}`);
  return res.data.loans || [];
}

export async function createLoan(payload: Record<string, any>): Promise<import("@/types").LoanFacility> {
  const res = await api.post("/loans", payload);
  return res.data.loan;
}

export async function addLoanInstallment(loanId: number, payload: Record<string, any>): Promise<import("@/types").LoanFacility> {
  const res = await api.post(`/loans/${loanId}/installments`, payload);
  return res.data.loan;
}

export async function deleteLoanInstallment(loanId: number, installmentId: number): Promise<import("@/types").LoanFacility> {
  const res = await api.delete(`/loans/${loanId}/installments/${installmentId}`);
  return res.data.loan;
}

export async function deleteLoan(loanId: number): Promise<void> {
  await api.delete(`/loans/${loanId}`);
}

export async function getEmployeeLoans(params?: {
  status?: string;
  employee_name?: string;
}): Promise<import("@/types").EmployeeLoan[]> {
  const q = new URLSearchParams();
  if (params?.status && params.status !== "all") q.set("status", params.status);
  if (params?.employee_name) q.set("employee_name", params.employee_name);
  const res = await api.get(`/employee-loans${q.toString() ? `?${q.toString()}` : ""}`);
  return res.data.loans || [];
}

export async function createEmployeeLoan(payload: Record<string, any>): Promise<import("@/types").EmployeeLoan> {
  const res = await api.post("/employee-loans", payload);
  return res.data.loan;
}

export async function addEmployeeLoanPayment(loanId: number, payload: Record<string, any>): Promise<import("@/types").EmployeeLoan> {
  const res = await api.post(`/employee-loans/${loanId}/payments`, payload);
  return res.data.loan;
}

export async function deleteEmployeeLoanPayment(loanId: number, paymentId: number): Promise<import("@/types").EmployeeLoan> {
  const res = await api.delete(`/employee-loans/${loanId}/payments/${paymentId}`);
  return res.data.loan;
}

export async function deleteEmployeeLoan(loanId: number): Promise<void> {
  await api.delete(`/employee-loans/${loanId}`);
}

export async function getIncomingReceivablesAging(): Promise<import("@/types").IncomingReceivablesAgingResponse> {
  const res = await api.get("/incoming-transactions/receivables/aging");
  return res.data;
}

export async function addIncomingPayment(txId: number, payload: Record<string, any>): Promise<import("@/types").IncomingTransaction> {
  const res = await api.post(`/incoming-transactions/${txId}/payments`, payload);
  return res.data.transaction;
}

export async function deleteIncomingPayment(txId: number, paymentId: number): Promise<import("@/types").IncomingTransaction> {
  const res = await api.delete(`/incoming-transactions/${txId}/payments/${paymentId}`);
  return res.data.transaction;
}

export async function getPrepaidExpenses(statusFilter?: string): Promise<import("@/types").PrepaidExpense[]> {
  const qs = statusFilter && statusFilter !== "all" ? `?status=${encodeURIComponent(statusFilter)}` : "";
  const res = await api.get(`/prepaid-expenses${qs}`);
  return res.data.prepaid_expenses || [];
}

export async function createPrepaidExpense(payload: Record<string, any>): Promise<import("@/types").PrepaidExpense> {
  const res = await api.post("/prepaid-expenses", payload);
  return res.data.prepaid;
}

export async function generatePrepaidAmortization(year: number, month: number): Promise<{ generated_count: number }> {
  const res = await api.post(`/prepaid-expenses/amortize?year=${year}&month=${month}`);
  return res.data;
}

export async function deletePrepaidExpense(id: number): Promise<void> {
  await api.delete(`/prepaid-expenses/${id}`);
}

export async function getInventoryAdjustments(params?: {
  adjustment_type?: string;
  start_date?: string;
  end_date?: string;
}): Promise<import("@/types").InventoryOpname[]> {
  const q = new URLSearchParams();
  if (params?.adjustment_type && params.adjustment_type !== "all") q.set("adjustment_type", params.adjustment_type);
  if (params?.start_date) q.set("start_date", params.start_date);
  if (params?.end_date) q.set("end_date", params.end_date);
  const res = await api.get(`/inventory-adjustments${q.toString() ? `?${q.toString()}` : ""}`);
  return res.data.adjustments || [];
}

export async function createInventoryAdjustment(payload: Record<string, any>): Promise<import("@/types").InventoryOpname> {
  const res = await api.post("/inventory-adjustments", payload);
  return res.data.adjustment;
}

export async function deleteInventoryAdjustment(id: number): Promise<void> {
  await api.delete(`/inventory-adjustments/${id}`);
}

export async function getJournalAdjustments(): Promise<import("@/types").JournalAdjustment[]> {
  const res = await api.get("/journal-adjustments");
  return res.data.journals || [];
}

export async function createJournalAdjustment(payload: Record<string, any>): Promise<import("@/types").JournalAdjustment> {
  const res = await api.post("/journal-adjustments", payload);
  return res.data.journal;
}

export async function deleteJournalAdjustment(id: number): Promise<void> {
  await api.delete(`/journal-adjustments/${id}`);
}

export async function testAiProviderConfig(payload: {
  provider: "sumopod" | "openrouter";
  api_key?: string;
  url?: string;
  model?: string;
}): Promise<import("@/types").AiProviderTestResult> {
  const res = await api.post("/config/test-ai-provider", payload);
  return res.data;
}

export async function getAiErrorLogs(
  provider?: "sumopod" | "openrouter",
  limit = 50
): Promise<import("@/types").AiErrorLogListResponse> {
  const params = new URLSearchParams();
  if (provider) params.set("provider", provider);
  params.set("limit", String(limit));
  const res = await api.get(`/config/ai-errors?${params.toString()}`);
  return res.data;
}

export async function clearAiErrorLogs(
  provider?: "sumopod" | "openrouter"
): Promise<{ ok: boolean; deleted_count: number; message: string }> {
  const params = new URLSearchParams();
  if (provider) params.set("provider", provider);
  const query = params.toString();
  const res = await api.delete(`/config/ai-errors${query ? `?${query}` : ""}`);
  return res.data;
}

// ─────────────────────────────────────────────────────────────
// Catatan Produksi, Stok Base Cake & Dashboard APIs
// ─────────────────────────────────────────────────────────────

export async function getProductionCatalog(): Promise<import("@/types").ProductionCatalogResponse> {
  const res = await api.get("/production/catalog");
  return res.data;
}

export async function syncProductionCatalog(
  attachMissingBase = true
): Promise<import("@/types").ProductionCatalogSyncResponse> {
  const res = await api.post(`/production/catalog/sync?attach_missing_base=${attachMissingBase}`);
  return res.data;
}

export async function getCustomCakeMappings(
  activeOnly = false
): Promise<import("@/types").CustomCakeBaseMapping[]> {
  const res = await api.get(`/production/custom-mappings?active_only=${activeOnly}`);
  return res.data.items || [];
}

export async function createCustomCakeMapping(payload: {
  custom_flavor: string;
  size_label: string;
  base_menu_product_id: number;
  qty_per_unit?: number;
  is_active?: boolean;
}): Promise<import("@/types").CustomCakeBaseMapping> {
  const res = await api.post("/production/custom-mappings", payload);
  return res.data.item;
}

export async function updateCustomCakeMapping(
  mappingId: number,
  payload: {
    custom_flavor: string;
    size_label: string;
    base_menu_product_id: number;
    qty_per_unit?: number;
    is_active?: boolean;
  }
): Promise<import("@/types").CustomCakeBaseMapping> {
  const res = await api.put(`/production/custom-mappings/${mappingId}`, payload);
  return res.data.item;
}

export async function deleteCustomCakeMapping(mappingId: number): Promise<void> {
  await api.delete(`/production/custom-mappings/${mappingId}`);
}

export async function getProductionBatches(params?: {
  start_date?: string;
  end_date?: string;
  limit?: number;
}): Promise<import("@/types").ProductionBatch[]> {
  const q = new URLSearchParams();
  if (params?.start_date) q.set("start_date", params.start_date);
  if (params?.end_date) q.set("end_date", params.end_date);
  if (params?.limit) q.set("limit", String(params.limit));
  const res = await api.get(`/production/batches${q.toString() ? `?${q.toString()}` : ""}`);
  return res.data.items || [];
}

export async function createProductionBatch(
  payload: import("@/types").ProductionBatchCreatePayload
): Promise<{
  ok: boolean;
  batch: import("@/types").ProductionBatch;
  deficit_items: Array<{
    entry_id?: number;
    base_menu_product_id: number;
    base_menu_name: string;
    new_balance: number;
  }>;
  warnings: string[];
}> {
  const res = await api.post("/production/batches", payload);
  return res.data;
}

export async function getProductionEntries(params?: {
  start_date?: string;
  end_date?: string;
  stream_type?: string;
  search?: string;
  only_reject?: boolean;
  limit?: number;
}): Promise<import("@/types").ProductionEntry[]> {
  const q = new URLSearchParams();
  if (params?.start_date) q.set("start_date", params.start_date);
  if (params?.end_date) q.set("end_date", params.end_date);
  if (params?.stream_type && params.stream_type !== "all") q.set("stream_type", params.stream_type);
  if (params?.search) q.set("search", params.search);
  if (params?.only_reject) q.set("only_reject", "true");
  if (params?.limit) q.set("limit", String(params.limit));
  const res = await api.get(`/production/entries${q.toString() ? `?${q.toString()}` : ""}`);
  return res.data.items || [];
}

export async function updateProductionEntry(
  entryId: number,
  payload: Partial<import("@/types").ProductionEntryInput> & { production_date?: string }
): Promise<{
  ok: boolean;
  entry: import("@/types").ProductionEntry;
  deficit_items?: Array<{ base_menu_name: string; new_balance: number }>;
  warnings?: string[];
}> {
  const res = await api.put(`/production/entries/${entryId}`, payload);
  return res.data;
}

export async function deleteProductionEntry(entryId: number): Promise<void> {
  await api.delete(`/production/entries/${entryId}`);
}

export async function getProductionYesterdayPattern(
  targetDate?: string
): Promise<import("@/types").ProductionYesterdayPatternResponse> {
  const qs = targetDate ? `?target_date=${encodeURIComponent(targetDate)}` : "";
  const res = await api.get(`/production/yesterday-pattern${qs}`);
  return res.data;
}

export async function parseProductionText(
  text: string
): Promise<import("@/types").ProductionParseTextResponse> {
  const res = await api.post("/production/parse-text", { text });
  return res.data;
}

export async function getBaseCakeStock(params?: {
  flavor?: string;
  status?: string;
}): Promise<import("@/types").BaseCakeStockResponse> {
  const q = new URLSearchParams();
  if (params?.flavor && params.flavor !== "all") q.set("flavor", params.flavor);
  if (params?.status && params.status !== "all") q.set("status", params.status);
  const res = await api.get(`/production/base-stock${q.toString() ? `?${q.toString()}` : ""}`);
  return res.data;
}

export async function adjustBaseCakeStock(payload: {
  base_menu_product_id: number;
  ledger_type: "opening_balance" | "stock_adjustment";
  movement_date?: string;
  delta_qty?: number;
  target_physical_qty?: number;
  notes: string;
}): Promise<{
  ok: boolean;
  ledger_id: number;
  base_menu_product_id: number;
  base_menu_name: string;
  previous_balance: number;
  delta_qty: number;
  new_balance: number;
  movement_date: string;
}> {
  const res = await api.post("/production/base-stock/adjust", payload);
  return res.data;
}

export interface ProductionDashboardQueryParams {
  year?: number;
  month?: number;
  month_end?: number;
  start_date?: string;
  end_date?: string;
  stream_type?: string;
}

function buildProductionDashboardQuery(params?: ProductionDashboardQueryParams): string {
  const q = new URLSearchParams();
  if (params?.year !== undefined) q.set("year", String(params.year));
  if (params?.month !== undefined) q.set("month", String(params.month));
  if (params?.month_end !== undefined) q.set("month_end", String(params.month_end));
  if (params?.start_date) q.set("start_date", params.start_date);
  if (params?.end_date) q.set("end_date", params.end_date);
  if (params?.stream_type && params.stream_type !== "all") q.set("stream_type", params.stream_type);
  return q.toString();
}

export async function getProductionDashboard(
  params?: ProductionDashboardQueryParams
): Promise<import("@/types").ProductionDashboardResponse> {
  const qs = buildProductionDashboardQuery(params);
  const res = await api.get(`/production/dashboard${qs ? `?${qs}` : ""}`);
  return res.data;
}

export async function exportProductionDashboardCsv(
  params?: ProductionDashboardQueryParams
): Promise<void> {
  const qs = buildProductionDashboardQuery(params);
  const suffix = params?.start_date && params?.end_date
    ? `${params.start_date}_${params.end_date}`
    : `${params?.year || new Date().getFullYear()}-${String(params?.month || new Date().getMonth() + 1).padStart(2, "0")}`;
  return triggerCsvDownload(
    `/production/dashboard/export${qs ? `?${qs}` : ""}`,
    `laporan_produksi_${suffix}.csv`
  );
}

// ===== Opname Etalase Harian =====

export async function getStorefrontSkus(includeInactive: boolean = false): Promise<StorefrontSkuListResponse> {
  const res = await api.get<StorefrontSkuListResponse>("/opname-etalase/skus", {
    params: { include_inactive: includeInactive },
  });
  return res.data;
}

export async function createStorefrontSku(
  payload: StorefrontSkuCreatePayload
): Promise<{ ok: boolean; item: StorefrontSkuItem }> {
  const res = await api.post<{ ok: boolean; item: StorefrontSkuItem }>("/opname-etalase/skus", payload);
  return res.data;
}

export async function toggleStorefrontSku(
  skuId: number
): Promise<{ ok: boolean; item: StorefrontSkuItem }> {
  const res = await api.patch<{ ok: boolean; item: StorefrontSkuItem }>(
    `/opname-etalase/skus/${skuId}/toggle`
  );
  return res.data;
}

export async function getDailyStorefrontOpname(
  opnameDate: string
): Promise<StorefrontOpnameDailyResponse> {
  const res = await api.get<StorefrontOpnameDailyResponse>("/opname-etalase/daily", {
    params: { opname_date: opnameDate },
  });
  return res.data;
}

export async function submitDailyStorefrontOpname(
  payload: StorefrontOpnameSubmitPayload
): Promise<StorefrontOpnameSubmitResponse> {
  const res = await api.post<StorefrontOpnameSubmitResponse>("/opname-etalase/daily/submit", payload);
  return res.data;
}

export interface StorefrontOpnameHistoryParams {
  start_date?: string;
  end_date?: string;
  only_variance?: boolean;
  only_return?: boolean;
  limit?: number;
}

export async function getStorefrontOpnameHistory(
  params?: StorefrontOpnameHistoryParams
): Promise<StorefrontOpnameHistoryResponse> {
  const res = await api.get<StorefrontOpnameHistoryResponse>("/opname-etalase/history", {
    params: {
      ...(params?.start_date ? { start_date: params.start_date } : {}),
      ...(params?.end_date ? { end_date: params.end_date } : {}),
      ...(params?.only_variance ? { only_variance: true } : {}),
      ...(params?.only_return ? { only_return: true } : {}),
      ...(params?.limit ? { limit: params.limit } : {}),
    },
  });
  return res.data;
}

export async function importProductionExcel(
  file: File,
  options?: { dry_run?: boolean; year?: number; month?: number }
): Promise<import("@/types").ProductionExcelImportResult> {
  const form = new FormData();
  form.append("file", file);
  form.append("dry_run", String(options?.dry_run ?? true));
  if (options?.year !== undefined) form.append("year", String(options.year));
  if (options?.month !== undefined) form.append("month", String(options.month));
  const res = await api.post<import("@/types").ProductionExcelImportResult>(
    "/production/import/excel",
    form,
    { headers: { "Content-Type": "multipart/form-data" } }
  );
  return res.data;
}

export async function importProductionGoogleSheet(payload: {
  sheet_url: string;
  dry_run?: boolean;
  year?: number;
  month?: number;
}): Promise<import("@/types").ProductionExcelImportResult> {
  const res = await api.post<import("@/types").ProductionExcelImportResult>(
    "/production/import/google-sheet",
    {
      sheet_url: payload.sheet_url,
      dry_run: payload.dry_run ?? true,
      ...(payload.year !== undefined ? { year: payload.year } : {}),
      ...(payload.month !== undefined ? { month: payload.month } : {}),
    }
  );
  return res.data;
}

export async function importStorefrontOpnameExcel(
  file: File,
  options?: { dry_run?: boolean; months?: string[]; overwrite_existing?: boolean }
): Promise<import("@/types").StorefrontOpnameImportResult> {
  const form = new FormData();
  form.append("file", file);
  form.append("dry_run", String(options?.dry_run ?? true));
  if (options?.months && options.months.length > 0) {
    form.append("months", options.months.join(","));
  }
  form.append("overwrite_existing", String(options?.overwrite_existing ?? false));
  const res = await api.post<import("@/types").StorefrontOpnameImportResult>(
    "/opname-etalase/import/excel",
    form,
    { headers: { "Content-Type": "multipart/form-data" } }
  );
  return res.data;
}

export async function importStorefrontOpnameGoogleSheet(payload: {
  sheet_url: string;
  dry_run?: boolean;
  months?: string[];
  overwrite_existing?: boolean;
}): Promise<import("@/types").StorefrontOpnameImportResult> {
  const res = await api.post<import("@/types").StorefrontOpnameImportResult>(
    "/opname-etalase/import/google-sheet",
    {
      sheet_url: payload.sheet_url,
      dry_run: payload.dry_run ?? true,
      ...(payload.months && payload.months.length > 0 ? { months: payload.months } : {}),
      overwrite_existing: payload.overwrite_existing ?? false,
    }
  );
  return res.data;
}

export interface StorefrontOpnameDashboardQueryParams {
  year?: number;
  month?: number;
  month_end?: number;
  start_date?: string;
  end_date?: string;
  category?: string;
  include_draft?: boolean;
}

function buildStorefrontOpnameDashboardQuery(
  params?: StorefrontOpnameDashboardQueryParams
): string {
  const q = new URLSearchParams();
  if (params?.year !== undefined) q.set("year", String(params.year));
  if (params?.month !== undefined) q.set("month", String(params.month));
  if (params?.month_end !== undefined) q.set("month_end", String(params.month_end));
  if (params?.start_date) q.set("start_date", params.start_date);
  if (params?.end_date) q.set("end_date", params.end_date);
  if (params?.category && params.category !== "all") q.set("category", params.category);
  if (params?.include_draft) q.set("include_draft", "true");
  return q.toString();
}

export async function getStorefrontOpnameDashboard(
  params?: StorefrontOpnameDashboardQueryParams
): Promise<import("@/types").StorefrontOpnameDashboardResponse> {
  const qs = buildStorefrontOpnameDashboardQuery(params);
  const res = await api.get<import("@/types").StorefrontOpnameDashboardResponse>(
    `/opname-etalase/dashboard${qs ? `?${qs}` : ""}`
  );
  return res.data;
}

export async function exportStorefrontOpnameDashboardCsv(
  params?: StorefrontOpnameDashboardQueryParams
): Promise<void> {
  const qs = buildStorefrontOpnameDashboardQuery(params);
  const suffix =
    params?.start_date && params?.end_date
      ? `${params.start_date}_${params.end_date}`
      : `${params?.year || new Date().getFullYear()}-${String(
          params?.month || new Date().getMonth() + 1
        ).padStart(2, "0")}`;
  return triggerCsvDownload(
    `/opname-etalase/dashboard/export${qs ? `?${qs}` : ""}`,
    `rekap_opname_etalase_${suffix}.csv`
  );
}

export async function getInventorySummary(): Promise<{
  ok: boolean;
  summary: import("@/types").InventoryStockSummary;
  accounting_mode: "parallel" | "ledger";
  cutover_date: string | null;
  can_view_financial: boolean;
}> {
  const res = await api.get("/inventory/summary");
  return res.data;
}

export async function getInventoryItems(params?: {
  search?: string;
  category?: string;
  only_stocked?: boolean;
  only_low_stock?: boolean;
  status_filter?: string;
}): Promise<import("@/types").InventoryStockOverviewResponse> {
  const res = await api.get<import("@/types").InventoryStockOverviewResponse>("/inventory/items", {
    params,
  });
  return res.data;
}

export async function getInventoryItemLedger(
  masterItemId: number,
  limit = 100
): Promise<import("@/types").InventoryItemLedgerResponse> {
  const res = await api.get<import("@/types").InventoryItemLedgerResponse>(
    `/inventory/items/${masterItemId}/ledger`,
    { params: { limit } }
  );
  return res.data;
}

export async function updateInventoryStockConfig(
  masterItemId: number,
  payload: { is_stocked?: boolean; min_stock?: number | null; clear_min_stock?: boolean }
): Promise<{ ok: boolean; master_item_id: number; is_stocked: boolean; min_stock: number | null }> {
  const res = await api.put(`/inventory/items/${masterItemId}/stock-config`, payload);
  return res.data;
}

export async function createInventoryOpeningBalance(payload: {
  master_item_id: number;
  qty: number;
  unit?: string;
  unit_cost?: number;
  total_value?: number;
  movement_date?: string;
  expired_date?: string;
  notes?: string;
}) {
  const res = await api.post("/inventory/opening-balance", payload);
  return res.data;
}

export async function getMaterialOpnameSessions(limit = 50): Promise<{
  ok: boolean;
  can_view_financial: boolean;
  sessions: import("@/types").MaterialOpnameSessionRow[];
}> {
  const res = await api.get("/inventory/opname-sessions", { params: { limit } });
  return res.data;
}

export async function submitMaterialOpnameSession(payload: {
  opname_date?: string;
  title?: string;
  category_filter?: string;
  performed_by?: string;
  notes?: string;
  sync_to_accounting_opname?: boolean;
  lines: Array<{
    master_item_id: number;
    physical_qty: number;
    unit?: string;
    is_anomaly_confirmed?: boolean;
    notes?: string;
  }>;
}): Promise<{ ok: boolean; session: import("@/types").MaterialOpnameSessionRow }> {
  const res = await api.post("/inventory/opname-sessions", payload);
  return res.data;
}

async function triggerBlobDownload(
  endpoint: string,
  filename: string,
  mimeType: string,
  params?: Record<string, string | boolean | undefined>
): Promise<void> {
  const res = await api.get(endpoint, { params, responseType: "blob" });
  const blob = new Blob([res.data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function getInventoryOpnameTemplates(): Promise<{
  ok: boolean;
  templates: import("@/types").OpnameDivisionTemplate[];
}> {
  const res = await api.get("/inventory/opname-templates");
  return res.data;
}

export async function updateInventoryOpnameTemplates(
  templates: Array<{
    id?: string;
    name: string;
    default_staff: string;
    schedule_hint: string;
    categories: string[];
    description: string;
  }>
): Promise<{
  ok: boolean;
  templates: import("@/types").OpnameDivisionTemplate[];
}> {
  const res = await api.put("/inventory/opname-templates", { templates });
  return res.data;
}

export async function resetInventoryOpnameTemplates(): Promise<{
  ok: boolean;
  templates: import("@/types").OpnameDivisionTemplate[];
}> {
  const res = await api.post("/inventory/opname-templates/reset");
  return res.data;
}

export async function downloadInventoryOpnameTemplate(params: {
  template_id: string;
  format: "xlsx" | "csv";
  blind_mode: boolean;
  opname_date?: string;
  staff_name?: string;
}): Promise<void> {
  const ext = params.format === "csv" ? "csv" : "xlsx";
  const mimeType =
    ext === "csv"
      ? "text/csv;charset=utf-8;"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const slug = params.template_id.replace(/[^a-z0-9_-]+/gi, "_");
  const dateSuffix = params.opname_date || new Date().toISOString().slice(0, 10);
  return triggerBlobDownload(
    "/inventory/opname-templates/export",
    `template_opname_${slug}_${dateSuffix}.${ext}`,
    mimeType,
    {
      template_id: params.template_id,
      format: params.format,
      blind_mode: params.blind_mode,
      opname_date: params.opname_date,
      staff_name: params.staff_name,
    }
  );
}

export async function parseInventoryOpnameUpload(
  file: File
): Promise<import("@/types").ParsedOpnameUploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await api.post<import("@/types").ParsedOpnameUploadResponse>(
    "/inventory/opname-templates/import-parse",
    formData
  );
  return res.data;
}

export async function getInventoryAlerts(params?: {
  as_of_date?: string;
  expiry_days_ahead?: number;
}): Promise<import("@/types").InventoryAlertsResponse> {
  const res = await api.get<import("@/types").InventoryAlertsResponse>("/inventory/alerts", {
    params,
  });
  return res.data;
}

export async function createInventoryReorderDraft(payload: {
  master_item_ids?: number[];
  as_of_date?: string;
}): Promise<{ ok: boolean; created: boolean; request_id: number | null; request_number: string | null }> {
  const res = await api.post("/inventory/reorder-draft", payload);
  return res.data;
}

export async function triggerInventoryTelegramAlert(payload?: {
  today_date?: string;
  force?: boolean;
}): Promise<{ ok: boolean; sent: boolean; reason?: string; date?: string }> {
  const res = await api.post("/inventory/alerts/notify-telegram", payload || { force: true });
  return res.data;
}

export async function getInventoryHppComparison(params: {
  month: number;
  year: number;
}): Promise<import("@/types").HppRecipeVsActualResponse> {
  const res = await api.get<import("@/types").HppRecipeVsActualResponse>("/inventory/hpp-comparison", {
    params,
  });
  return res.data;
}

export async function getInventoryAccountingMode(): Promise<import("@/types").InventoryAccountingModeResponse> {
  const res = await api.get<import("@/types").InventoryAccountingModeResponse>("/inventory/accounting-mode");
  return res.data;
}

export async function setInventoryAccountingMode(payload: {
  mode: "parallel" | "ledger";
  cutover_date?: string;
}): Promise<import("@/types").InventoryAccountingModeResponse> {
  const res = await api.post<import("@/types").InventoryAccountingModeResponse>(
    "/inventory/accounting-mode",
    payload
  );
  return res.data;
}

// ── Staff Auth & WebAuthn Passkey ─────────────────────────────────────────────

export async function getStaffLoginDirectory(): Promise<import("@/types").StaffLoginDirectoryItem[]> {
  const res = await api.get<{ ok: boolean; items: import("@/types").StaffLoginDirectoryItem[] }>(
    "/auth/staff-directory"
  );
  return res.data.items || [];
}

export async function staffLoginWithPin(payload: {
  staff_code: string;
  pin: string;
}) {
  const res = await api.post("/auth/staff-login-pin", payload);
  return res.data;
}

export async function beginPasskeyRegistration(): Promise<any> {
  const res = await api.post<{ ok: boolean; options: any }>("/auth/passkey/register/options");
  return res.data.options;
}

export async function finishPasskeyRegistration(payload: {
  credential: Record<string, any>;
  device_name?: string;
}): Promise<import("@/types").WebAuthnCredentialInfo> {
  const res = await api.post<{ ok: boolean; credential: import("@/types").WebAuthnCredentialInfo }>(
    "/auth/passkey/register/verify",
    payload
  );
  return res.data.credential;
}

export async function beginPasskeyLogin(staff_code?: string): Promise<{
  options: any;
  challenge_token: string;
}> {
  const res = await api.post<{ ok: boolean; options: any; challenge_token: string }>(
    "/auth/passkey/login/options",
    staff_code ? { staff_code } : {}
  );
  return { options: res.data.options, challenge_token: res.data.challenge_token };
}

export async function finishPasskeyLogin(payload: {
  challenge_token: string;
  credential: Record<string, any>;
}) {
  const res = await api.post("/auth/passkey/login/verify", payload);
  return res.data;
}

export async function getMyPasskeys(): Promise<import("@/types").WebAuthnCredentialInfo[]> {
  const res = await api.get<{ ok: boolean; items: import("@/types").WebAuthnCredentialInfo[] }>(
    "/auth/passkey/my-credentials"
  );
  return res.data.items || [];
}

export async function revokeMyPasskey(credentialId: number): Promise<void> {
  await api.delete(`/auth/passkey/my-credentials/${credentialId}`);
}

// ── Admin Staff Management ────────────────────────────────────────────────────

export async function listStaffAccounts(includeInactive = true): Promise<import("@/types").StaffAccount[]> {
  const res = await api.get<{ ok: boolean; items: import("@/types").StaffAccount[] }>("/staff", {
    params: { include_inactive: includeInactive },
  });
  return res.data.items || [];
}

export async function createStaffAccount(payload: {
  staff_code: string;
  name: string;
  role: import("@/types").UserRole;
  pin: string;
  is_active?: boolean;
}): Promise<import("@/types").StaffAccount> {
  const res = await api.post<{ ok: boolean; item: import("@/types").StaffAccount }>("/staff", payload);
  return res.data.item;
}

export async function updateStaffAccount(
  staffId: number,
  payload: { name?: string; role?: import("@/types").UserRole; is_active?: boolean }
): Promise<import("@/types").StaffAccount> {
  const res = await api.put<{ ok: boolean; item: import("@/types").StaffAccount }>(
    `/staff/${staffId}`,
    payload
  );
  return res.data.item;
}

export async function resetStaffPin(staffId: number, pin: string): Promise<import("@/types").StaffAccount> {
  const res = await api.post<{ ok: boolean; item: import("@/types").StaffAccount }>(
    `/staff/${staffId}/reset-pin`,
    { pin }
  );
  return res.data.item;
}

export async function revokeStaffCredential(staffId: number, credentialId: number): Promise<void> {
  await api.delete(`/staff/${staffId}/credentials/${credentialId}`);
}

export async function revokeAllStaffPasskeys(staffId: number): Promise<number> {
  const res = await api.post<{ ok: boolean; revoked_count: number }>(
    `/staff/${staffId}/revoke-all-passkeys`
  );
  return res.data.revoked_count;
}

export async function generateMyTelegramLink(): Promise<import("@/types").StaffTelegramLinkResponse> {
  const res = await api.post<import("@/types").StaffTelegramLinkResponse>("/auth/telegram/link-token");
  return res.data;
}

export async function generateStaffTelegramLink(
  staffId: number
): Promise<import("@/types").StaffTelegramLinkResponse> {
  const res = await api.post<import("@/types").StaffTelegramLinkResponse>(
    `/staff/${staffId}/telegram-link`
  );
  return res.data;
}

export async function unlinkStaffTelegram(staffId: number): Promise<import("@/types").StaffAccount> {
  const res = await api.delete<{ ok: boolean; item: import("@/types").StaffAccount }>(
    `/staff/${staffId}/telegram-link`
  );
  return res.data.item;
}

// ── Storage Racks & QR Stock Card ─────────────────────────────────────────────

export async function listRacks(params?: {
  rack_type?: string;
  zone?: string;
  search?: string;
  include_inactive?: boolean;
}): Promise<import("@/types").StorageRackSummary[]> {
  const res = await api.get<{ ok: boolean; racks: import("@/types").StorageRackSummary[] }>("/racks", {
    params,
  });
  return res.data.racks || [];
}

export async function listUnassignedMaterials(
  search?: string
): Promise<import("@/types").UnassignedMaterialItem[]> {
  const res = await api.get<{ ok: boolean; items: import("@/types").UnassignedMaterialItem[] }>(
    "/racks/unassigned",
    { params: search ? { search } : undefined }
  );
  return res.data.items || [];
}

export async function listRackAssetCandidates(
  search?: string
): Promise<import("@/types").RackAssetCandidate[]> {
  const res = await api.get<{ ok: boolean; assets: import("@/types").RackAssetCandidate[] }>(
    "/racks/asset-candidates",
    { params: search ? { search } : undefined }
  );
  return res.data.assets || [];
}

export async function createRack(payload: {
  code: string;
  name: string;
  rack_type: import("@/types").RackType;
  zone?: import("@/types").RackZone;
  fixed_asset_id?: number | null;
  description?: string;
  is_active?: boolean;
}): Promise<import("@/types").RackDetailResponse> {
  const res = await api.post<import("@/types").RackDetailResponse>("/racks", payload);
  return res.data;
}

export async function updateRack(
  rackId: number,
  payload: {
    code?: string;
    name?: string;
    rack_type?: import("@/types").RackType;
    zone?: import("@/types").RackZone;
    fixed_asset_id?: number | null;
    description?: string;
    is_active?: boolean;
  }
): Promise<import("@/types").RackDetailResponse> {
  const res = await api.put<import("@/types").RackDetailResponse>(`/racks/${rackId}`, payload);
  return res.data;
}

export async function setRackItems(
  rackId: number,
  payload: {
    items: Array<{
      master_item_id?: number | null;
      storefront_sku_id?: number | null;
      min_qty?: number | null;
      max_qty?: number | null;
      tracking_mode?: string;
      layer_label?: string | null;
      sort_order?: number;
    }>;
    force_remove_nonzero?: boolean;
  }
): Promise<import("@/types").RackDetailResponse> {
  const res = await api.put<import("@/types").RackDetailResponse>(`/racks/${rackId}/items`, payload);
  return res.data;
}

export async function getRackDetail(rackId: number, limit = 40): Promise<import("@/types").RackDetailResponse> {
  const res = await api.get<import("@/types").RackDetailResponse>(`/racks/${rackId}`, {
    params: { limit },
  });
  return res.data;
}

export async function getRackByQrToken(
  qrToken: string,
  limit = 40
): Promise<import("@/types").RackDetailResponse> {
  const res = await api.get<import("@/types").RackDetailResponse>(`/racks/label/${qrToken}`, {
    params: { limit },
  });
  return res.data;
}

export async function executeRackTransaction(
  rackId: number,
  payload: {
    rack_item_id: number;
    action: import("@/types").RackActionType;
    qty: number;
    unit?: string;
    packaging_id?: number | null;
    target_rack_id?: number | null;
    sync_to_global?: boolean;
    notes?: string;
  }
): Promise<import("@/types").RackDetailResponse> {
  const res = await api.post<import("@/types").RackDetailResponse>(
    `/racks/${rackId}/transactions`,
    payload
  );
  return res.data;
}

