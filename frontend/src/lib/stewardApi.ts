import { api } from "@/lib/api";

export type StewardMode = "dry_run" | "suggest_only" | "auto_safe";

export interface StewardBlockingReason {
  type: string;
  message: string;
  session_ids?: number[];
  conflict_item_id?: number;
}

export interface StewardSuggestedPackaging {
  label: string;
  purchase_unit: string;
  retail_qty: number;
  retail_unit: string;
  base_qty: number;
  base_unit: string;
  keywords?: string;
}

export interface StewardProposal {
  id: number;
  proposal_type: string;
  status: "pending_review" | "approved" | "auto_applied" | "rejected" | "failed" | "superseded";
  is_blocked: boolean;
  target_item_id: number | null;
  source_item_ids: number[];
  proposed_payload: {
    target_item_name?: string;
    source_item_names?: string[];
    canonical_name?: string;
    aliases_to_add?: string[];
    unit_compatible?: boolean;
    base_unit?: string | null;
    requires_target_packaging_upgrade?: boolean;
    unit_warnings?: string[];
    suggested_satuan_resep?: string | null;
    suggested_konversi_resep?: number | null;
    suggested_packagings?: StewardSuggestedPackaging[];
  };
  impact_summary: {
    expenses?: number;
    menu_ingredients?: number;
    purchase_request_items?: number;
    inventory_lots?: number;
    inventory_movements?: number;
    material_opname_lines?: number;
  };
  blocking_reasons: StewardBlockingReason[];
  confidence: number;
  reasoning: string;
  dedup_signature: string;
  run_id: number | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  error_message: string | null;
  created_at: string | null;
}

export interface StewardRun {
  id: number;
  trigger_source: string;
  mode: StewardMode;
  status: "running" | "completed" | "failed";
  candidates_scanned: number;
  skipped_blacklisted: number;
  ai_auto_rejected_count: number;
  proposals_created: number;
  blocked_count: number;
  auto_applied_count: number;
  tx_synced_count: number;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface StewardRejection {
  id: number;
  item_id_a: number;
  item_name_a: string;
  item_id_b: number;
  item_name_b: string;
  source: "admin" | "ai_auto";
  confidence: number | null;
  reason: string | null;
  rejected_by: string;
  created_at: string | null;
}

export async function fetchStewardProposals(params?: {
  status?: string;
  blocked_only?: boolean;
  min_confidence?: number;
}): Promise<{ ok: boolean; total: number; proposals: StewardProposal[] }> {
  const res = await api.get("/master-items/steward/proposals", { params });
  return res.data;
}

export async function fetchStewardRuns(limit = 20): Promise<{ ok: boolean; runs: StewardRun[] }> {
  const res = await api.get("/master-items/steward/runs", { params: { limit } });
  return res.data;
}

export async function fetchStewardRejections(source?: "admin" | "ai_auto"): Promise<{
  ok: boolean;
  rejections: StewardRejection[];
}> {
  const res = await api.get("/master-items/steward/rejections", {
    params: source ? { source } : undefined,
  });
  return res.data;
}

export async function triggerStewardRun(payload: {
  mode: StewardMode;
  min_score?: number;
  max_pairs?: number;
  run_backfill?: boolean;
  notify_owner?: boolean;
}): Promise<{ ok: boolean; run: StewardRun }> {
  const res = await api.post("/master-items/steward/run", payload);
  return res.data;
}

export async function approveStewardProposal(
  proposalId: number,
  review_note?: string
): Promise<{ ok: boolean; proposal: StewardProposal }> {
  const res = await api.post(`/master-items/steward/proposals/${proposalId}/approve`, {
    review_note: review_note || null,
  });
  return res.data;
}

export async function rejectStewardProposal(
  proposalId: number,
  review_note?: string
): Promise<{ ok: boolean; proposal: StewardProposal }> {
  const res = await api.post(`/master-items/steward/proposals/${proposalId}/reject`, {
    review_note: review_note || null,
  });
  return res.data;
}

export async function recheckStewardProposal(
  proposalId: number
): Promise<{ ok: boolean; proposal: StewardProposal }> {
  const res = await api.post(`/master-items/steward/proposals/${proposalId}/recheck`);
  return res.data;
}

export async function deleteStewardRejection(rejectionId: number): Promise<{ ok: boolean }> {
  const res = await api.delete(`/master-items/steward/rejections/${rejectionId}`);
  return res.data;
}
