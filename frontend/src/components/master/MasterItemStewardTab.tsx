import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Check,
  ExternalLink,
  History,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  StewardMode,
  StewardProposal,
  StewardRejection,
  StewardRun,
  approveStewardProposal,
  deleteStewardRejection,
  fetchStewardProposals,
  fetchStewardRejections,
  fetchStewardRuns,
  recheckStewardProposal,
  rejectStewardProposal,
  triggerStewardRun,
} from "@/lib/stewardApi";

interface MasterItemStewardTabProps {
  isAdmin: boolean;
  onNavigate?: (path: string) => void;
}

type StewardView = "proposals" | "rejections" | "runs";
type ProposalFilter = "pending_review" | "blocked" | "approved" | "auto_applied" | "rejected" | "all";

const STATUS_LABEL: Record<StewardProposal["status"], string> = {
  pending_review: "Menunggu Review",
  approved: "Disetujui",
  auto_applied: "Auto-Merged",
  rejected: "Ditolak",
  failed: "Gagal",
  superseded: "Digantikan",
};

function formatTime(iso: string | null): string {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export const MasterItemStewardTab: React.FC<MasterItemStewardTabProps> = ({ isAdmin, onNavigate }) => {
  const [view, setView] = useState<StewardView>("proposals");
  const [proposalFilter, setProposalFilter] = useState<ProposalFilter>("pending_review");
  const [runMode, setRunMode] = useState<StewardMode>("suggest_only");

  const [proposals, setProposals] = useState<StewardProposal[]>([]);
  const [rejections, setRejections] = useState<StewardRejection[]>([]);
  const [runs, setRuns] = useState<StewardRun[]>([]);

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [actionId, setActionId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const hasActiveRun = runs.some((r) => r.status === "running");

  const loadData = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const [propRes, rejRes, runRes] = await Promise.all([
        fetchStewardProposals({
          status:
            proposalFilter === "all" || proposalFilter === "blocked"
              ? undefined
              : proposalFilter,
          blocked_only: proposalFilter === "blocked",
        }),
        fetchStewardRejections(),
        fetchStewardRuns(20),
      ]);
      setProposals(propRes.proposals || []);
      setRejections(rejRes.rejections || []);
      setRuns(runRes.runs || []);
    } catch (err: any) {
      setError(
        err?.response?.data?.detail || "Gagal memuat data AI Steward. Periksa koneksi server."
      );
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [proposalFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Auto-poll saat masih ada siklus AI Steward yang berjalan di background
  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = window.setInterval(() => {
      loadData({ silent: true });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, loadData]);

  const handleRunAudit = async () => {
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await triggerStewardRun({
        mode: runMode,
        max_pairs: 50,
        min_score: 0.65,
        run_backfill: runMode !== "dry_run",
        notify_owner: runMode !== "dry_run",
      });
      const r = res.run;
      if (r.status === "running") {
        setNotice(
          `Siklus #${r.id} (${r.mode}) sedang berjalan di background agar tidak timeout. Halaman akan diperbarui otomatis.`
        );
      } else {
        setNotice(
          `Siklus (${r.mode}) selesai: ${r.proposals_created} proposal baru, ${r.blocked_count} diblokir, ${r.auto_applied_count} auto-merged, ${r.ai_auto_rejected_count} di-cache AI.`
        );
      }
      await loadData({ silent: true });
    } catch (err: any) {
      setError(err?.response?.data?.detail || "Gagal menjalankan audit AI Steward.");
    } finally {
      setRunning(false);
    }
  };

  const handleApprove = async (p: StewardProposal) => {
    setActionId(p.id);
    setError(null);
    setNotice(null);
    try {
      await approveStewardProposal(p.id);
      setNotice(
        `Proposal #${p.id} disetujui. Item telah digabung ke '${p.proposed_payload.canonical_name || p.proposed_payload.target_item_name}'.`
      );
      await loadData();
    } catch (err: any) {
      setError(err?.response?.data?.detail || `Gagal menyetujui proposal #${p.id}.`);
    } finally {
      setActionId(null);
    }
  };

  const handleReject = async (p: StewardProposal) => {
    setActionId(p.id);
    setError(null);
    setNotice(null);
    try {
      await rejectStewardProposal(p.id, "Ditolak manual dari halaman review AI Steward.");
      setNotice(`Proposal #${p.id} ditolak dan dimasukkan ke blacklist permanen.`);
      await loadData();
    } catch (err: any) {
      setError(err?.response?.data?.detail || `Gagal menolak proposal #${p.id}.`);
    } finally {
      setActionId(null);
    }
  };

  const handleRecheck = async (p: StewardProposal) => {
    setActionId(p.id);
    setError(null);
    setNotice(null);
    try {
      const res = await recheckStewardProposal(p.id);
      if (!res.proposal.is_blocked) {
        setNotice(`Proposal #${p.id} sudah bersih dari konflik dan siap di-approve!`);
      } else {
        setNotice(`Proposal #${p.id} masih memiliki konflik yang perlu diperbaiki.`);
      }
      await loadData({ silent: true });
    } catch (err: any) {
      setError(err?.response?.data?.detail || `Gagal memeriksa ulang proposal #${p.id}.`);
    } finally {
      setActionId(null);
    }
  };

  const navigateToPath = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
    } else if (typeof window !== "undefined") {
      window.location.href = path;
    }
  };

  const handleDeleteRejection = async (id: number) => {
    setActionId(id);
    setError(null);
    try {
      await deleteStewardRejection(id);
      setRejections((prev) => prev.filter((r) => r.id !== id));
    } catch (err: any) {
      setError(err?.response?.data?.detail || "Gagal menghapus pasangan dari blacklist.");
    } finally {
      setActionId(null);
    }
  };

  const blockedPendingCount = proposals.filter(
    (p) => p.status === "pending_review" && p.is_blocked
  ).length;

  return (
    <div className="space-y-4">
      {/* Header & Kontrol Audit */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-[color:var(--ledger-hairline)] pb-3.5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--brand-accent-ink)]" />
            <h2 className="text-base font-semibold text-[var(--ledger-ink)] tracking-tight">
              AI Master Item Steward
            </h2>
          </div>
          <p className="text-xs text-[var(--ledger-muted)] max-w-2xl">
            Audit duplikat AI berjalan otomatis 1× sehari pukul 02:30 WIB; delta sync transaksi
            tetap berjalan 5× sehari. Konflik opname diblokir otomatis untuk review Owner/Manager.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <>
              <label htmlFor="steward-mode" className="sr-only">
                Mode audit steward
              </label>
              <select
                id="steward-mode"
                value={runMode}
                onChange={(e) => setRunMode(e.target.value as StewardMode)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="dry_run">Dry Run (Simulasi)</option>
                <option value="suggest_only">Suggest Only (Antrean)</option>
                <option value="auto_safe">Auto Safe (≥ 92%)</option>
              </select>
              <Button
                type="button"
                size="sm"
                onClick={handleRunAudit}
                disabled={running || hasActiveRun}
                className="h-9 gap-1.5"
              >
                {running || hasActiveRun ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>{hasActiveRun ? "Audit Berjalan..." : running ? "Memulai..." : "Jalankan Audit"}</span>
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => loadData()}
            disabled={loading}
            className="h-9 gap-1.5"
            aria-label="Muat ulang data steward"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      </div>

      {/* Feedback Banner */}
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex items-start justify-between gap-2 rounded-md border border-[color:var(--signal-cleared)]/40 bg-[color:var(--signal-cleared)]/5 px-3 py-2.5 text-xs text-[var(--ledger-ink)]"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            aria-label="Tutup pemberitahuan"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Switcher Sub-View */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-input p-0.5 bg-muted/40">
          {(
            [
              { id: "proposals", label: "Proposal Merge", icon: Sparkles },
              { id: "rejections", label: `Blacklist (${rejections.length})`, icon: Ban },
              { id: "runs", label: "Riwayat Audit", icon: History },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-background text-foreground border border-border/60"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {view === "proposals" && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "pending_review", label: "Menunggu" },
                {
                  id: "blocked",
                  label:
                    blockedPendingCount > 0 ? `Diblokir (${blockedPendingCount})` : "Diblokir",
                },
                { id: "approved", label: "Disetujui" },
                { id: "auto_applied", label: "Auto-Merged" },
                { id: "rejected", label: "Ditolak" },
                { id: "all", label: "Semua" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setProposalFilter(f.id)}
                className={cn(
                  "px-2.5 py-1 rounded-md text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  proposalFilter === f.id
                    ? "border-[color:var(--ledger-ink)] bg-[var(--ledger-ink)] text-background"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Loading State */}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground border border-dashed border-border rounded-md">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Memuat data AI Steward...</span>
        </div>
      )}

      {/* VIEW 1: Proposals */}
      {!loading && view === "proposals" && (
        <>
          {proposals.length === 0 ? (
            <div className="py-12 px-4 text-center border border-dashed border-border rounded-md space-y-1.5">
              <p className="text-sm font-medium text-foreground">
                Tidak ada proposal pada filter ini
              </p>
              <p className="text-xs text-muted-foreground">
                Katalog sudah bersih atau jalankan audit baru untuk memindai potensi duplikat.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border border border-border rounded-md bg-card">
              {proposals.map((p) => {
                const payload = p.proposed_payload || {};
                const impact = p.impact_summary || {};
                const confPct = Math.round((p.confidence || 0) * 100);
                const busy = actionId === p.id;
                return (
                  <div key={p.id} className="p-4 space-y-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-mono text-muted-foreground">#{p.id}</span>
                          <span className="text-sm font-semibold text-foreground break-words">
                            {payload.canonical_name || payload.target_item_name || `Item #${p.target_item_id}`}
                          </span>
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-muted text-foreground">
                            {confPct}% yakin
                          </span>
                          <span
                            className={cn(
                              "text-[11px] font-medium px-2 py-0.5 rounded border",
                              p.status === "pending_review"
                                ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                                : p.status === "approved" || p.status === "auto_applied"
                                  ? "border-[color:var(--signal-cleared)]/40 bg-[color:var(--signal-cleared)]/10 text-foreground"
                                  : "border-border bg-muted text-muted-foreground"
                            )}
                          >
                            {STATUS_LABEL[p.status]}
                          </span>
                          {p.is_blocked && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded border border-destructive/50 bg-destructive/10 text-destructive">
                              <ShieldAlert className="w-3 h-3" />
                              Diblokir
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Menggabungkan:{" "}
                          <span className="text-foreground font-medium">
                            {(payload.source_item_names || p.source_item_ids.map((id) => `#${id}`)).join(", ")}
                          </span>
                        </p>
                      </div>

                      {isAdmin && p.status === "pending_review" && (
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => handleReject(p)}
                            className="h-8 gap-1 text-xs"
                          >
                            <X className="w-3.5 h-3.5" />
                            Tolak
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy || p.is_blocked}
                            onClick={() => handleApprove(p)}
                            title={
                              p.is_blocked
                                ? "Selesaikan konflik pemblokir sebelum menyetujui merge."
                                : "Setujui dan gabungkan item"
                            }
                            className="h-8 gap-1 text-xs"
                          >
                            {busy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            Setujui Merge
                          </Button>
                        </div>
                      )}
                    </div>

                    {p.reasoning && (
                      <p className="text-xs text-foreground/90 leading-relaxed">{p.reasoning}</p>
                    )}

                    {/* Blocking Reasons + Tombol Perbaikan Langsung */}
                    {p.blocking_reasons.length > 0 && (
                      <div className="rounded border border-destructive/40 bg-destructive/5 px-3 py-2.5 space-y-2">
                        <div className="space-y-1">
                          {p.blocking_reasons.map((b, idx) => (
                            <p key={idx} className="text-xs text-destructive font-medium">
                              • {b.message || b.type}
                            </p>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {p.target_item_id && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => navigateToPath(`/master?edit_id=${p.target_item_id}`)}
                              className="h-7 gap-1 text-[11px] border-destructive/30 text-foreground hover:bg-background"
                            >
                              <ExternalLink className="w-3 h-3" />
                              Perbaiki Target: {payload.target_item_name || `#${p.target_item_id}`}
                            </Button>
                          )}
                          {p.source_item_ids.map((sid, sIdx) => {
                            const sName = payload.source_item_names?.[sIdx] || `#${sid}`;
                            return (
                              <Button
                                key={sid}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => navigateToPath(`/master?edit_id=${sid}`)}
                                className="h-7 gap-1 text-[11px] border-destructive/30 text-foreground hover:bg-background"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Perbaiki Sumber: {sName}
                              </Button>
                            );
                          })}
                          {p.blocking_reasons.map((b, idx) =>
                            b.conflict_item_id ? (
                              <Button
                                key={`conflict-${idx}`}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => navigateToPath(`/master?edit_id=${b.conflict_item_id}`)}
                                className="h-7 gap-1 text-[11px] border-destructive/30 text-foreground hover:bg-background"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Lihat Item Bentrok #{b.conflict_item_id}
                              </Button>
                            ) : b.type === "opname_session_conflict" ? (
                              <Button
                                key={`opname-${idx}`}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => navigateToPath("/stok-bahan")}
                                className="h-7 gap-1 text-[11px] border-destructive/30 text-foreground hover:bg-background"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Buka Stok Opname
                              </Button>
                            ) : null
                          )}
                          {isAdmin && p.status === "pending_review" && (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={busy}
                              onClick={() => handleRecheck(p)}
                              className="h-7 gap-1 text-[11px]"
                            >
                              <RefreshCw className={cn("w-3 h-3", busy && "animate-spin")} />
                              Periksa Ulang
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Impact & Unit Metadata */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                      <span>Transaksi: <strong className="text-foreground">{impact.expenses ?? 0}</strong></span>
                      <span>PR: <strong className="text-foreground">{impact.purchase_request_items ?? 0}</strong></span>
                      <span>Lot Stok: <strong className="text-foreground">{impact.inventory_lots ?? 0}</strong></span>
                      <span>Mutasi: <strong className="text-foreground">{impact.inventory_movements ?? 0}</strong></span>
                      <span>Opname: <strong className="text-foreground">{impact.material_opname_lines ?? 0}</strong></span>
                      {payload.base_unit && (
                        <span>Satuan Dasar: <strong className="text-foreground">{payload.base_unit}</strong></span>
                      )}
                      {payload.requires_target_packaging_upgrade && (
                        <span className="text-foreground font-medium">• Upgrade kemasan otomatis</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* VIEW 2: Blacklist */}
      {!loading && view === "rejections" && (
        <>
          {rejections.length === 0 ? (
            <div className="py-12 px-4 text-center border border-dashed border-border rounded-md">
              <p className="text-sm font-medium text-foreground">Blacklist masih kosong</p>
              <p className="text-xs text-muted-foreground mt-1">
                Pasangan yang ditolak admin atau AI (`ai_auto`) akan tercatat di sini agar tidak dicek ulang.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto border border-border rounded-md">
              <table className="w-full text-xs text-left">
                <thead className="bg-muted/50 text-muted-foreground border-b border-border">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Pasangan Item</th>
                    <th className="py-2.5 px-3 font-medium">Sumber</th>
                    <th className="py-2.5 px-3 font-medium">Alasan</th>
                    <th className="py-2.5 px-3 font-medium">Dicatat</th>
                    {isAdmin && <th className="py-2.5 px-3 text-right font-medium">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {rejections.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-3 font-medium text-foreground">
                        {r.item_name_a} <span className="text-muted-foreground">≠</span> {r.item_name_b}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded bg-muted text-[11px] font-medium">
                          {r.source === "admin" ? "Admin" : "AI Cache"}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-muted-foreground max-w-xs">
                        {r.reason || "-"}
                      </td>
                      <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                        {formatTime(r.created_at)}
                      </td>
                      {isAdmin && (
                        <td className="py-2.5 px-3 text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={actionId === r.id}
                            onClick={() => handleDeleteRejection(r.id)}
                            aria-label={`Hapus blacklist ${r.item_name_a} dan ${r.item_name_b}`}
                            className="h-7 px-2 text-destructive hover:text-destructive"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* VIEW 3: Run History */}
      {!loading && view === "runs" && (
        <>
          {runs.length === 0 ? (
            <div className="py-12 px-4 text-center border border-dashed border-border rounded-md">
              <p className="text-sm font-medium text-foreground">Belum ada riwayat siklus</p>
              <p className="text-xs text-muted-foreground mt-1">
                Siklus otomatis akan berjalan setiap hari pukul 02:30 WIB.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto border border-border rounded-md">
              <table className="w-full text-xs text-left">
                <thead className="bg-muted/50 text-muted-foreground border-b border-border">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Waktu</th>
                    <th className="py-2.5 px-3 font-medium">Mode / Pemicu</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Scan</th>
                    <th className="py-2.5 px-3 font-medium text-right">Proposal</th>
                    <th className="py-2.5 px-3 font-medium text-right">Diblokir</th>
                    <th className="py-2.5 px-3 font-medium text-right">Auto</th>
                    <th className="py-2.5 px-3 font-medium text-right">AI Cache</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-3 whitespace-nowrap text-muted-foreground">
                        {formatTime(r.started_at)}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-foreground">
                        {r.mode} <span className="text-muted-foreground">({r.trigger_source})</span>
                      </td>
                      <td className="py-2.5 px-3">{r.status}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.candidates_scanned}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.proposals_created}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.blocked_count}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.auto_applied_count}</td>
                      <td className="py-2.5 px-3 text-right font-mono">{r.ai_auto_rejected_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
};
