import React, { useState, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AiChatProviderId,
  AiErrorLogListResponse,
  AiProviderTestResult,
  SystemConfig,
} from "@/types";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  api,
  clearAiErrorLogs,
  getAiErrorLogs,
  migrateLegacyOngkir,
  reanalyzeAssets,
  testAiProviderConfig,
} from "@/lib/api";
import { formatRupiah } from "@/lib/formatters";
import { toast } from "sonner";
import { TelegramIcon } from "@/components/ui/TelegramIcon";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { MasterDataSection } from "./MasterDataSection";
import { MonthlyBudgetConfigSection } from "./MonthlyBudgetConfigSection";
import { BankAccountSection } from "./BankAccountSection";
import { StaffManagementSection } from "./StaffManagementSection";
import {
  AiErrorLogPanel,
  AiProviderStatusBadge,
  AiProviderTestBox,
} from "./AiProviderLogSection";
import {
  Save,
  Bot,
  Cpu,
  Percent,
  FlaskConical,
  FileSpreadsheet,
  RefreshCw,
  Upload,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Database,
  ExternalLink,
  Target,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  RotateCcw,
  Layers,
  Shield,
  Landmark,
  MessageSquare,
  Users,
} from "lucide-react";

interface ConfigTabProps {
  config: SystemConfig | null;
  onRefreshConfig: () => void;
}

export const ConfigTab: React.FC<ConfigTabProps> = ({ config, onRefreshConfig }) => {
  const queryClient = useQueryClient();
  const [activeSection, setActiveSection] = useState<string>("master-data");

  // Form states
  const [telegramToken, setTelegramToken] = useState("");
  const [pinChatId, setPinChatId] = useState("");
  const [allowedThreadId, setAllowedThreadId] = useState(7);
  const [allowedThreadIds, setAllowedThreadIds] = useState("");
  const [tukarCashThreadIds, setTukarCashThreadIds] = useState("");
  const [ongkirThreadIds, setOngkirThreadIds] = useState("");
  const [requestBelanjaThreadId, setRequestBelanjaThreadId] = useState<number | "">("");
  const [requestBelanjaChatId, setRequestBelanjaChatId] = useState("");
  const [produksiChatId, setProduksiChatId] = useState("");
  const [produksiThreadIds, setProduksiThreadIds] = useState("");
  const [produksiReminderEnabled, setProduksiReminderEnabled] = useState(true);
  const [produksiReminderHour, setProduksiReminderHour] = useState(20);
  const [opnameChatId, setOpnameChatId] = useState("");
  const [opnameThreadIds, setOpnameThreadIds] = useState("");
  const [opnameReminderEnabled, setOpnameReminderEnabled] = useState(true);
  const [opnameReminderHour, setOpnameReminderHour] = useState(21);
  const [botPassword, setBotPassword] = useState("");
  const [adminInputPassword, setAdminInputPassword] = useState("");
  const [purchasingPassword, setPurchasingPassword] = useState("");
  const [warehousePassword, setWarehousePassword] = useState("");
  const [staffPassword, setStaffPassword] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");

  const [sumopodApiKey, setSumopodApiKey] = useState("");
  const [sumopodModel, setSumopodModel] = useState("seed-2-0-mini");
  const [sumopodUrl, setSumopodUrl] = useState("https://ai.sumopod.com/v1/chat/completions");

  const [aiAnalysisApiKey, setAiAnalysisApiKey] = useState("");
  const [aiAnalysisUrl, setAiAnalysisUrl] = useState("https://openrouter.ai/api/v1/chat/completions");
  const [aiAnalysisModel, setAiAnalysisModel] = useState("openai/gpt-4o-mini");

  const [aiChatDefaultProvider, setAiChatDefaultProvider] = useState<"openrouter" | "sumopod">("openrouter");
  const [aiChatDefaultModel, setAiChatDefaultModel] = useState("");
  const [aiChatOpenrouterModels, setAiChatOpenrouterModels] = useState(
    "openai/gpt-4o-mini,google/gemini-2.5-flash,anthropic/claude-3.5-sonnet,deepseek/deepseek-chat-v3-0324"
  );
  const [aiChatSumopodModels, setAiChatSumopodModels] = useState("seed-2-0-mini,gpt-4o-mini,gpt-4o,claude-3-5-sonnet");

  const [spreadsheetId, setSpreadsheetId] = useState("");
  const [monthlyBudgetLimit, setMonthlyBudgetLimit] = useState<number>(0);
  const [categoryBudgets, setCategoryBudgets] = useState<Record<string, number>>({});
  const [assetThreshold, setAssetThreshold] = useState<number>(500000);
  const [assetDefaultLife, setAssetDefaultLife] = useState<number>(48);
  const [isReanalyzingAssets, setIsReanalyzingAssets] = useState(false);
  const [isMigratingOngkir, setIsMigratingOngkir] = useState(false);

  // UI helpers
  const [showTokens, setShowTokens] = useState(false);
  const [showRolePasswords, setShowRolePasswords] = useState<Record<string, boolean>>({
    staff: false,
    purchasing: false,
    warehouse: false,
    admin_input: false,
    bot: false,
  });

  const toggleRolePassword = (key: string) => {
    setShowRolePasswords((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const [isSaving, setIsSaving] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isUploadingCreds, setIsUploadingCreds] = useState(false);

  // AI test
  const [aiTestText, setAiTestText] = useState("Beli terigu cakra 2 sak 520rb dan mentega 100rb lunas");
  const [aiTestResult, setAiTestResult] = useState<any | null>(null);
  const [isAiTesting, setIsAiTesting] = useState(false);

  // AI provider connection tests & error logs
  const [testingProvider, setTestingProvider] = useState<Record<AiChatProviderId, boolean>>({
    sumopod: false,
    openrouter: false,
  });
  const [providerTestResult, setProviderTestResult] = useState<
    Record<AiChatProviderId, AiProviderTestResult | null>
  >({
    sumopod: null,
    openrouter: null,
  });
  const [errorLogFilter, setErrorLogFilter] = useState<"all" | AiChatProviderId>("all");
  const [isClearingAiErrors, setIsClearingAiErrors] = useState(false);
  const errorLogPanelRef = useRef<HTMLDivElement | null>(null);

  const {
    data: aiErrorData,
    isLoading: isAiErrorsLoading,
    isError: isAiErrorsError,
    refetch: refetchAiErrors,
  } = useQuery<AiErrorLogListResponse>({
    queryKey: ["ai-error-logs", errorLogFilter],
    queryFn: () =>
      getAiErrorLogs(errorLogFilter === "all" ? undefined : errorLogFilter, 50),
    enabled: Boolean(config),
    staleTime: 15_000,
  });

  // Sync state from config (write-only untuk token & password; selalu kosongkan field rahasia)
  useEffect(() => {
    if (config) {
      setTelegramToken("");
      setPinChatId(config.dashboard_pin_chat_id || "");
      setAllowedThreadId(config.allowed_thread_id || 7);
      setAllowedThreadIds(config.allowed_thread_ids || "");
      setTukarCashThreadIds(config.tukar_cash_thread_ids || "");
      setOngkirThreadIds(config.ongkir_thread_ids || "");
      setRequestBelanjaThreadId(
        config.request_belanja_thread_id !== undefined && config.request_belanja_thread_id !== null
          ? config.request_belanja_thread_id
          : ""
      );
      setRequestBelanjaChatId(config.request_belanja_chat_id || "");
      setProduksiChatId(config.produksi_chat_id || "");
      setProduksiThreadIds(config.produksi_thread_ids || "");
      setProduksiReminderEnabled(
        config.produksi_reminder_enabled !== undefined ? Boolean(config.produksi_reminder_enabled) : true
      );
      setProduksiReminderHour(
        typeof config.produksi_reminder_hour === "number" ? config.produksi_reminder_hour : 20
      );
      setOpnameChatId(config.opname_chat_id || "");
      setOpnameThreadIds(config.opname_thread_ids || "");
      setOpnameReminderEnabled(
        config.opname_reminder_enabled !== undefined ? Boolean(config.opname_reminder_enabled) : true
      );
      setOpnameReminderHour(
        typeof config.opname_reminder_hour === "number" ? config.opname_reminder_hour : 21
      );
      setBotPassword("");
      setAdminInputPassword("");
      setPurchasingPassword("");
      setWarehousePassword("");
      setStaffPassword("");
      setWebhookUrl(config.webhook_url || "");

      setSumopodApiKey("");
      setSumopodModel(config.ai_model || "seed-2-0-mini");
      setSumopodUrl(config.ai_url || "https://ai.sumopod.com/v1/chat/completions");

      setAiAnalysisApiKey("");
      setAiAnalysisUrl(config.ai_analysis_url || "https://openrouter.ai/api/v1/chat/completions");
      setAiAnalysisModel(config.ai_analysis_model || "openai/gpt-4o-mini");
      const rawDefProv = (config.ai_chat_default_provider || "openrouter").toLowerCase();
      setAiChatDefaultProvider(rawDefProv === "sumopod" ? "sumopod" : "openrouter");
      setAiChatDefaultModel(config.ai_chat_default_model || "");
      setAiChatOpenrouterModels(
        config.ai_chat_openrouter_models ||
          "openai/gpt-4o-mini,google/gemini-2.5-flash,anthropic/claude-3.5-sonnet,deepseek/deepseek-chat-v3-0324"
      );
      setAiChatSumopodModels(
        config.ai_chat_sumopod_models || "seed-2-0-mini,gpt-4o-mini,gpt-4o,claude-3-5-sonnet"
      );

      setSpreadsheetId(config.spreadsheet_id || "");
      setMonthlyBudgetLimit(config.monthly_budget_limit || 0);
      setCategoryBudgets(config.category_budgets || {});
      setAssetThreshold(config.asset_capitalization_threshold ?? 500000);
      setAssetDefaultLife(config.asset_default_useful_life_months ?? 48);
    }
  }, [config]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const payload: any = {
        allowed_thread_id: Number(allowedThreadId),
        allowed_thread_ids: allowedThreadIds.trim(),
        tukar_cash_thread_ids: tukarCashThreadIds.trim(),
        ongkir_thread_ids: ongkirThreadIds.trim(),
        report_thread_id: Number(allowedThreadId),
        dashboard_pin_thread_id: Number(allowedThreadId),
        sumopod_model: sumopodModel,
        sumopod_url: sumopodUrl,
        ai_analysis_url: aiAnalysisUrl.trim(),
        ai_analysis_model: aiAnalysisModel.trim(),
        ai_chat_default_provider: aiChatDefaultProvider,
        ai_chat_default_model: aiChatDefaultModel.trim(),
        ai_chat_openrouter_models: aiChatOpenrouterModels.trim(),
        ai_chat_sumopod_models: aiChatSumopodModels.trim(),
        spreadsheet_id: spreadsheetId.trim(),
        request_belanja_chat_id: requestBelanjaChatId.trim(),
        request_belanja_thread_id:
          requestBelanjaThreadId !== "" ? Number(requestBelanjaThreadId) : null,
        produksi_chat_id: produksiChatId.trim(),
        produksi_thread_ids: produksiThreadIds.trim(),
        produksi_reminder_enabled: Boolean(produksiReminderEnabled),
        produksi_reminder_hour: Math.min(23, Math.max(0, Number(produksiReminderHour) || 20)),
        opname_chat_id: opnameChatId.trim(),
        opname_thread_ids: opnameThreadIds.trim(),
        opname_reminder_enabled: Boolean(opnameReminderEnabled),
        opname_reminder_hour: Math.min(23, Math.max(0, Number(opnameReminderHour) || 21)),
        webhook_url: webhookUrl.trim(),
        monthly_budget_limit: Number(monthlyBudgetLimit) || 0,
        category_budgets: categoryBudgets,
        asset_capitalization_threshold: Number(assetThreshold) || 0,
        asset_default_useful_life_months: Number(assetDefaultLife) || 48,
      };

      if (botPassword.trim()) payload.bot_password = botPassword.trim();
      if (adminInputPassword.trim()) payload.admin_input_password = adminInputPassword.trim();
      if (purchasingPassword.trim()) payload.purchasing_password = purchasingPassword.trim();
      if (warehousePassword.trim()) payload.warehouse_password = warehousePassword.trim();
      if (staffPassword.trim()) payload.staff_password = staffPassword.trim();
      if (telegramToken.trim()) payload.telegram_token = telegramToken.trim();
      if (pinChatId.trim()) payload.dashboard_pin_chat_id = pinChatId.trim();
      if (sumopodApiKey.trim()) payload.sumopod_api_key = sumopodApiKey.trim();
      if (aiAnalysisApiKey.trim()) payload.ai_analysis_api_key = aiAnalysisApiKey.trim();

      const res = await api.put("/config", payload);
      toast.success(res.data.message || "Pengaturan berhasil disimpan!");
      setProviderTestResult({ sumopod: null, openrouter: null });
      queryClient.invalidateQueries({ queryKey: ["ai-chat-models"] });
      queryClient.invalidateQueries({ queryKey: ["ai-error-logs"] });
      onRefreshConfig();
    } catch (err: any) {
      toast.error(err.response?.data?.detail || "Gagal menyimpan pengaturan");
    } finally {
      setIsSaving(false);
    }
  };

  const handleUploadCredentials = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || !e.target.files[0]) return;
    const file = e.target.files[0];
    if (!file.name.endsWith(".json")) {
      toast.error("File harus berekstensi .json (Google Service Account key)");
      return;
    }

    setIsUploadingCreds(true);
    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await api.post("/config/upload-credentials", formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      toast.success(res.data.message || "File kredensial Google Service Account berhasil disimpan!");
      onRefreshConfig();
    } catch (err: any) {
      toast.error(err.response?.data?.detail || "Gagal mengunggah file kredensial");
    } finally {
      setIsUploadingCreds(false);
    }
  };

  const handleSyncSheets = async () => {
    setIsSyncing(true);
    try {
      const res = await api.post("/config/sync-sheets");
      if (res.data.synced_count > 0) {
        toast.success(`Sinkronisasi selesai! ${res.data.synced_count} baris data dikirim ke Google Sheets.`);
      } else {
        toast.info(res.data.message || "Tidak ada data baru yang perlu disinkronkan ke Google Sheets.");
      }
      onRefreshConfig();
    } catch (err: any) {
      const errorMsg =
        (typeof err.response?.data?.detail === "string" && err.response.data.detail.trim()) ||
        err.response?.data?.message ||
        "Gagal sinkronisasi ke Google Sheets. Pastikan spreadsheet telah di-share ke email Service Account dengan akses Editor.";
      toast.error(errorMsg);
    } finally {
      setIsSyncing(false);
    }
  };

  const [isSyncingTelegram, setIsSyncingTelegram] = useState(false);

  const handleSyncTelegramUsers = async () => {
    setIsSyncingTelegram(true);
    try {
      const res = await api.post("/config/sync-telegram-users");
      toast.success(res.data.message || `Berhasil menyinkronkan ${res.data.updated_count} transaksi dari Telegram!`);
      onRefreshConfig();
    } catch (err: any) {
      toast.error(err.response?.data?.detail || "Gagal menyinkronkan user dari Telegram");
    } finally {
      setIsSyncingTelegram(false);
    }
  };

  const handleTestAi = async () => {
    if (!aiTestText.trim()) return;
    setIsAiTesting(true);
    try {
      const res = await api.post("/config/test-ai", { text: aiTestText });
      setAiTestResult(res.data.result);
      if (res.data.ok) {
        toast.success("AI berhasil mengekstrak data!");
      } else {
        toast.error(res.data.result?.message || "Ekstraksi AI gagal");
      }
      queryClient.invalidateQueries({ queryKey: ["ai-error-logs"] });
    } catch (err: any) {
      toast.error(err.response?.data?.detail || "Gagal memproses tes AI");
      queryClient.invalidateQueries({ queryKey: ["ai-error-logs"] });
    } finally {
      setIsAiTesting(false);
    }
  };

  const handleTestProviderConfig = async (provider: AiChatProviderId) => {
    setTestingProvider((prev) => ({ ...prev, [provider]: true }));
    try {
      const payload =
        provider === "sumopod"
          ? {
              provider,
              api_key: sumopodApiKey.trim() || undefined,
              url: sumopodUrl.trim() || undefined,
              model: sumopodModel.trim() || undefined,
            }
          : {
              provider,
              api_key: aiAnalysisApiKey.trim() || undefined,
              url: aiAnalysisUrl.trim() || undefined,
              model: aiAnalysisModel.trim() || undefined,
            };
      const res = await testAiProviderConfig(payload);
      setProviderTestResult((prev) => ({ ...prev, [provider]: res }));
      if (res.ok) {
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
      queryClient.invalidateQueries({ queryKey: ["ai-error-logs"] });
      onRefreshConfig();
    } catch (err: any) {
      const msg = err?.response?.data?.detail || `Gagal menguji konfigurasi ${provider}.`;
      toast.error(msg);
    } finally {
      setTestingProvider((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleClearAiErrors = async (provider?: AiChatProviderId) => {
    setIsClearingAiErrors(true);
    try {
      const res = await clearAiErrorLogs(provider);
      toast.success(res.message);
      queryClient.invalidateQueries({ queryKey: ["ai-error-logs"] });
      onRefreshConfig();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Gagal membersihkan log error AI.");
    } finally {
      setIsClearingAiErrors(false);
    }
  };

  const handleFocusErrorLogs = (provider: AiChatProviderId) => {
    setErrorLogFilter(provider);
    errorLogPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} berhasil disalin ke clipboard!`);
  };

  if (!config) {
    return <div className="p-8 text-center text-slate-500">Memuat konfigurasi sistem...</div>;
  }

  return (
    <div className="space-y-3.5 max-w-5xl mx-auto">
      {/* Action Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-0.5">
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className="text-xs font-semibold px-2.5 py-1 rounded-lg border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 shadow-xs"
          >
            <Database className="w-3 h-3 mr-1.5 text-blue-600 inline" />
            {config.total_expenses} Transaksi PostgreSQL
          </Badge>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleSyncTelegramUsers}
          disabled={isSyncingTelegram}
          className="rounded-xl text-xs border-sky-300 text-sky-700 hover:bg-sky-50 dark:border-sky-800 dark:text-sky-300 dark:hover:bg-sky-950/40 gap-1.5 font-medium h-8 w-fit self-start sm:self-center"
        >
          <TelegramIcon className="w-3.5 h-3.5 text-[#229ED9]" />
          {isSyncingTelegram ? "Menyinkronkan..." : "Sync User Telegram"}
        </Button>
      </div>

      <Tabs value={activeSection} onValueChange={setActiveSection} className="w-full space-y-3.5">
        <TabsList className="grid grid-cols-2 sm:grid-cols-6 w-full h-auto p-1 gap-1 bg-slate-100/90 rounded-2xl border border-slate-200/70">
          <TabsTrigger
            value="master-data"
            className="gap-1.5 py-2 text-xs font-semibold rounded-xl data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-sm"
          >
            <Layers className="w-4 h-4 text-blue-600" />
            <span>Master Data</span>
          </TabsTrigger>
          <TabsTrigger
            value="rekening"
            className="gap-1.5 py-2 text-xs font-semibold rounded-xl data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-sm"
          >
            <Landmark className="w-4 h-4 text-sky-600" />
            <span>Rekening Setup</span>
          </TabsTrigger>
          <TabsTrigger
            value="anggaran"
            className="gap-1.5 py-2 text-xs font-semibold rounded-xl data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-sm"
          >
            <Target className="w-4 h-4 text-emerald-600" />
            <span>Target Anggaran</span>
          </TabsTrigger>
          <TabsTrigger
            value="integrasi"
            className="gap-1.5 py-2 text-xs font-semibold rounded-xl data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-sm"
          >
            <Bot className="w-4 h-4 text-indigo-600" />
            <span>Bot & Integrasi</span>
          </TabsTrigger>
          <TabsTrigger
            value="ai-test"
            className="gap-1.5 py-2 text-xs font-semibold rounded-xl data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-sm"
          >
            <FlaskConical className="w-4 h-4 text-purple-600" />
            <span>Uji Coba AI</span>
          </TabsTrigger>
          <TabsTrigger
            value="staff-access"
            className="gap-1.5 py-2 text-xs font-semibold rounded-xl data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-sm"
          >
            <Users className="w-4 h-4 text-emerald-700" />
            <span>Staf &amp; Akses</span>
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Master Data */}
        <TabsContent value="master-data" className="pt-1 space-y-5">
          <MasterDataSection onRefreshConfig={onRefreshConfig} />

          {/* Kebijakan Aset Tetap (SAK EMKM) & Migrasi Ongkir */}
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="p-4 md:p-5 pb-2">
              <CardTitle className="text-sm md:text-base font-semibold text-slate-900">
                Kebijakan Inventaris Aset Tetap (SAK EMKM) &amp; Migrasi Data
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 md:p-5 pt-2 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    Minimal Harga Kapitalisasi Aset (Rp)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    value={assetThreshold}
                    onChange={(e) => setAssetThreshold(Number(e.target.value || 0))}
                    className="h-10 text-xs rounded-xl"
                  />
                  <span className="text-[11px] text-slate-500 block mt-1">
                    Pembelian aset &ge; batas ini masuk Neraca (1-2100) dan disusutkan. Di bawah batas ini masuk inventaris sebagai Peralatan Nilai Rendah (6-2200).
                  </span>
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    Masa Manfaat Default Aset (Bulan)
                  </label>
                  <Input
                    type="number"
                    min={1}
                    value={assetDefaultLife}
                    onChange={(e) => setAssetDefaultLife(Number(e.target.value || 48))}
                    className="h-10 text-xs rounded-xl"
                  />
                  <span className="text-[11px] text-slate-500 block mt-1">
                    Standar UMKM/SAK EMKM peralatan &amp; mesin umumnya 48 bulan (4 tahun) garis lurus.
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <Button
                  type="button"
                  size="sm"
                  disabled={isReanalyzingAssets}
                  onClick={async () => {
                    setIsReanalyzingAssets(true);
                    try {
                      const res = await reanalyzeAssets({
                        asset_capitalization_threshold: Number(assetThreshold) || 0,
                        asset_default_useful_life_months: Number(assetDefaultLife) || 48,
                      });
                      toast.success(res.message);
                      onRefreshConfig();
                    } catch (err: any) {
                      toast.error(err?.response?.data?.detail || "Gagal menganalisa ulang aset.");
                    } finally {
                      setIsReanalyzingAssets(false);
                    }
                  }}
                  className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl h-9 text-xs font-semibold gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isReanalyzingAssets ? "animate-spin" : ""}`} />
                  {isReanalyzingAssets ? "Menganalisa..." : "Simpan & Analisa Ulang Aset"}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isMigratingOngkir}
                  onClick={async () => {
                    setIsMigratingOngkir(true);
                    try {
                      const res = await migrateLegacyOngkir(false);
                      toast.success(res.message);
                    } catch (err: any) {
                      toast.error(err?.response?.data?.detail || "Gagal memigrasi ongkir.");
                    } finally {
                      setIsMigratingOngkir(false);
                    }
                  }}
                  className="rounded-xl h-9 text-xs font-semibold gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isMigratingOngkir ? "animate-spin" : ""}`} />
                  {isMigratingOngkir ? "Memigrasi..." : "Migrasi Ongkir Operasional → Ongkir"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Rekening Setup */}
        <TabsContent value="rekening" className="pt-1">
          <BankAccountSection />
        </TabsContent>

        {/* Tab 2: Target Anggaran Bulanan */}
        <TabsContent value="anggaran" className="pt-1">
          <MonthlyBudgetConfigSection config={config} onRefreshConfig={onRefreshConfig} />
        </TabsContent>

        {/* Tab 3: Bot & Integrasi (Telegram, AI, Sheets) */}
        <TabsContent value="integrasi" className="pt-1">
          <form onSubmit={handleSaveConfig} className="space-y-6">
            {/* 1. Telegram Bot Settings */}
            <Card className="border-slate-200 shadow-sm">
          <CardHeader className="p-3.5 sm:p-4 pb-2.5">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm md:text-base font-semibold text-slate-900 flex items-center gap-2">
                <Bot className="w-5 h-5 text-blue-500" />
                Konfigurasi Telegram Bot
              </CardTitle>
              <button
                type="button"
                onClick={() => setShowTokens(!showTokens)}
                className="text-xs text-slate-500 hover:text-slate-600 flex items-center gap-1 font-medium"
              >
                {showTokens ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {showTokens ? "Sembunyikan Nilai Rahasia" : "Lihat Nilai"}
              </button>
            </div>
          </CardHeader>
          <CardContent className="p-3.5 sm:p-4 pt-0 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Telegram Bot Token
                </label>
                <Input
                  type={showTokens ? "text" : "password"}
                  value={telegramToken}
                  onChange={(e) => setTelegramToken(e.target.value)}
                  placeholder={config.telegram_token_masked || "Masukkan token dari @BotFather"}
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Format: <code>123456789:ABCdefGHIjkl...</code>
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Chat ID Penerima PIN Login & Laporan
                </label>
                <Input
                  type="text"
                  value={pinChatId}
                  onChange={(e) => setPinChatId(e.target.value)}
                  placeholder="Contoh: 123456789 atau -100123456789"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  User ID atau Group ID Telegram tujuan pengiriman PIN
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Topic ID Default (Fallback)
                </label>
                <Input
                  type="number"
                  value={allowedThreadId}
                  onChange={(e) => setAllowedThreadId(Number(e.target.value))}
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Default: 7 (Topic bot Catatan Kerja)
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Semua Topic ID Diizinkan (Multi-Topic)
                </label>
                <Input
                  type="text"
                  value={allowedThreadIds}
                  onChange={(e) => setAllowedThreadIds(e.target.value)}
                  placeholder="Contoh: 7, 12, 15"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Pisahkan dengan koma jika bot melayani beberapa topic forum
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Topic ID Khusus Tukar Cash (Tarik Tunai Karyawan)
                </label>
                <Input
                  type="text"
                  value={tukarCashThreadIds}
                  onChange={(e) => setTukarCashThreadIds(e.target.value)}
                  placeholder="Contoh: 12"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Bukti transfer di topic ini otomatis masuk kategori "Tukar Cash"
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Topic ID Khusus Ongkir & Kurir
                </label>
                <Input
                  type="text"
                  value={ongkirThreadIds}
                  onChange={(e) => setOngkirThreadIds(e.target.value)}
                  placeholder="Contoh: 15"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Resi di topic ini otomatis masuk kategori "Operasional" (Ongkir)
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Topic ID Khusus Request Belanja
                </label>
                <Input
                  type="number"
                  value={requestBelanjaThreadId}
                  onChange={(e) =>
                    setRequestBelanjaThreadId(e.target.value === "" ? "" : Number(e.target.value))
                  }
                  placeholder="Contoh: 18 (kosongkan untuk pakai topic default)"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Notifikasi request belanja, pesanan purchasing, & penerimaan gudang dikirim ke topic ini
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Chat ID Grup Request Belanja (Opsional)
                </label>
                <Input
                  type="text"
                  value={requestBelanjaChatId}
                  onChange={(e) => setRequestBelanjaChatId(e.target.value)}
                  placeholder="Kosongkan jika sama dengan Grup Toko (-100... / link t.me/c/...)"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Otomatis memakai Grup Toko aktif bila kosong. Isi ID supergroup (-100...) atau tempel link topic Telegram jika beda grup.
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Topic ID Khusus Catatan Produksi
                </label>
                <Input
                  type="text"
                  value={produksiThreadIds}
                  onChange={(e) => setProduksiThreadIds(e.target.value)}
                  placeholder="Contoh: 21, 22"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Pesan teks, foto catatan, &amp; voice note di topic ini otomatis diproses sebagai draft produksi
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Chat ID Grup Produksi (Opsional)
                </label>
                <Input
                  type="text"
                  value={produksiChatId}
                  onChange={(e) => setProduksiChatId(e.target.value)}
                  placeholder="Kosongkan jika sama dengan Grup Toko"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Target grup Telegram untuk pengingat tutup shift produksi harian
                </span>
              </div>

              <div className="md:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/40">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Pengingat Harian Catatan Produksi (Telegram)
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Kirim pengingat otomatis jika staf dapur belum mengirim catatan produksi hari berjalan.
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="produksi-reminder-hour" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Jam (WIB)
                    </label>
                    <Input
                      id="produksi-reminder-hour"
                      type="number"
                      min={0}
                      max={23}
                      value={produksiReminderHour}
                      onChange={(e) => setProduksiReminderHour(Number(e.target.value))}
                      className="h-9 w-20 text-xs rounded-lg tabular-nums"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                    <Switch
                      checked={produksiReminderEnabled}
                      onCheckedChange={setProduksiReminderEnabled}
                    />
                    <span>{produksiReminderEnabled ? "Aktif" : "Nonaktif"}</span>
                  </label>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Topic Thread ID Opname Etalase (Opsional)
                </label>
                <Input
                  type="text"
                  value={opnameThreadIds}
                  onChange={(e) => setOpnameThreadIds(e.target.value)}
                  placeholder="Contoh: 31"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Topic ID Telegram tujuan ringkasan closing &amp; pengingat opname etalase
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Chat ID Grup Opname Etalase (Opsional)
                </label>
                <Input
                  type="text"
                  value={opnameChatId}
                  onChange={(e) => setOpnameChatId(e.target.value)}
                  placeholder="Kosongkan jika sama dengan Grup Toko / Produksi"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Target grup Telegram untuk notifikasi closing opname etalase harian
                </span>
              </div>

              <div className="md:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/40">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Pengingat Harian Opname Etalase (Telegram)
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Kirim pengingat otomatis bila etalase belum mengirim closing opname pada jam cutoff harian.
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="opname-reminder-hour" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Jam (WIB)
                    </label>
                    <Input
                      id="opname-reminder-hour"
                      type="number"
                      min={0}
                      max={23}
                      value={opnameReminderHour}
                      onChange={(e) => setOpnameReminderHour(Number(e.target.value))}
                      className="h-9 w-20 text-xs rounded-lg tabular-nums"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                    <Switch
                      checked={opnameReminderEnabled}
                      onCheckedChange={setOpnameReminderEnabled}
                    />
                    <span>{opnameReminderEnabled ? "Aktif" : "Nonaktif"}</span>
                  </label>
                </div>
              </div>

              <div className="md:col-span-2">
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Webhook URL (Opsional)
                </label>
                <Input
                  type="text"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://domain-anda.com/webhook"
                  className="h-10 text-xs rounded-xl"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 2. Kredensial & Password Akses Role (Divisi) */}
        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="p-3.5 sm:p-4 pb-2.5">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm md:text-base font-semibold text-slate-900 flex items-center gap-2">
                <Shield className="w-5 h-5 text-indigo-600" />
                Kredensial Login Divisi & Role Akses
              </CardTitle>
              <Badge variant="outline" className="text-xs bg-indigo-50 text-indigo-700 border-indigo-200">
                Otorisasi Terpisah
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Atur password login untuk masing-masing peran karyawan di web dan bot Telegram.
            </p>
          </CardHeader>
          <CardContent className="p-3.5 sm:p-4 pt-0 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold text-slate-800 block mb-1 flex items-center justify-between">
                  <span>Password Staf Dapur / Toko</span>
                  <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-700 border-slate-300">
                    Ajukan Belanja
                  </Badge>
                </label>
                <div className="relative">
                  <Input
                    type={showRolePasswords.staff || showTokens ? "text" : "password"}
                    value={staffPassword}
                    onChange={(e) => setStaffPassword(e.target.value)}
                    placeholder={config.staff_password_configured ? "•••••• (Isi hanya jika ingin mengubah)" : "Masukkan password baru"}
                    className="h-10 text-xs rounded-xl pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => toggleRolePassword("staff")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 focus:outline-none p-0.5"
                    aria-label={showRolePasswords.staff ? "Sembunyikan password staf" : "Tampilkan password staf"}
                  >
                    {showRolePasswords.staff ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Akses untuk membuat dan melihat daftar request belanja harian toko.
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-blue-900 block mb-1 flex items-center justify-between">
                  <span>Password Tim Purchasing</span>
                  <Badge variant="outline" className="text-[10px] bg-blue-50 text-blue-700 border-blue-300">
                    Mapping & Order
                  </Badge>
                </label>
                <div className="relative">
                  <Input
                    type={showRolePasswords.purchasing || showTokens ? "text" : "password"}
                    value={purchasingPassword}
                    onChange={(e) => setPurchasingPassword(e.target.value)}
                    placeholder={config.purchasing_password_configured ? "•••••• (Isi hanya jika ingin mengubah)" : "Masukkan password baru"}
                    className="h-10 text-xs rounded-xl border-blue-200 focus-visible:ring-blue-400 pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => toggleRolePassword("purchasing")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 focus:outline-none p-0.5"
                    aria-label={showRolePasswords.purchasing ? "Sembunyikan password purchasing" : "Tampilkan password purchasing"}
                  >
                    {showRolePasswords.purchasing ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Akses untuk mapping supplier, copy format WA/Email, dan eksekusi order.
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-emerald-900 block mb-1 flex items-center justify-between">
                  <span>Password Tim Gudang</span>
                  <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-300">
                    Pemeriksaan Fisik & Exp
                  </Badge>
                </label>
                <div className="relative">
                  <Input
                    type={showRolePasswords.warehouse || showTokens ? "text" : "password"}
                    value={warehousePassword}
                    onChange={(e) => setWarehousePassword(e.target.value)}
                    placeholder={config.warehouse_password_configured ? "•••••• (Isi hanya jika ingin mengubah)" : "Masukkan password baru"}
                    className="h-10 text-xs rounded-xl border-emerald-200 focus-visible:ring-emerald-400 pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => toggleRolePassword("warehouse")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 focus:outline-none p-0.5"
                    aria-label={showRolePasswords.warehouse ? "Sembunyikan password gudang" : "Tampilkan password gudang"}
                  >
                    {showRolePasswords.warehouse ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Akses untuk cek barang tiba, input kesesuaian qty, expired date, dan kondisi fisik.
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-amber-900 block mb-1 flex items-center justify-between">
                  <span>Password Admin Input</span>
                  <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-300">
                    Pencatatan Nota
                  </Badge>
                </label>
                <div className="relative">
                  <Input
                    type={showRolePasswords.admin_input || showTokens ? "text" : "password"}
                    value={adminInputPassword}
                    onChange={(e) => setAdminInputPassword(e.target.value)}
                    placeholder={config.admin_input_password_configured ? "•••••• (Isi hanya jika ingin mengubah)" : "Masukkan password baru"}
                    className="h-10 text-xs rounded-xl border-amber-200 focus-visible:ring-amber-400 pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => toggleRolePassword("admin_input")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 focus:outline-none p-0.5"
                    aria-label={showRolePasswords.admin_input ? "Sembunyikan password admin input" : "Tampilkan password admin input"}
                  >
                    {showRolePasswords.admin_input ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Akses untuk mencatat & koreksi transaksi pengeluaran/nota kasir.
                </span>
              </div>

              <div className="md:col-span-2">
                <label className="text-xs font-semibold text-slate-700 block mb-1 flex items-center justify-between">
                  <span>Password Otorisasi Bot Telegram</span>
                  <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-600 border-slate-300">
                    Grup Telegram
                  </Badge>
                </label>
                <div className="relative">
                  <Input
                    type={showRolePasswords.bot || showTokens ? "text" : "password"}
                    value={botPassword}
                    onChange={(e) => setBotPassword(e.target.value)}
                    placeholder={config.bot_password_configured ? "•••••• (Isi hanya jika ingin mengubah)" : "Masukkan password baru"}
                    className="h-10 text-xs rounded-xl pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => toggleRolePassword("bot")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 focus:outline-none p-0.5"
                    aria-label={showRolePasswords.bot ? "Sembunyikan password bot telegram" : "Tampilkan password bot telegram"}
                  >
                    {showRolePasswords.bot ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Password yang diketikkan staf di Telegram untuk mendaftarkan akunnya ke bot toko.
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 2. Sumopod AI Settings */}
        {(() => {
          const errorSummary = aiErrorData?.summary ||
            config.ai_error_summary || {
              sumopod: { error_count: 0, latest_error: null },
              openrouter: { error_count: 0, latest_error: null },
            };
          const sumopodSavedConfigured =
            config.sumopod_configured ??
            Boolean(
              config.sumopod_api_key_configured &&
                (config.ai_url || "").startsWith("http") &&
                (config.ai_model || "").trim()
            );
          const openrouterSavedConfigured =
            config.openrouter_configured ??
            Boolean(
              config.ai_analysis_api_key_configured &&
                (config.ai_analysis_url || "").startsWith("http") &&
                (config.ai_analysis_model || "").trim()
            );
          const sumopodHasUnsaved =
            Boolean(sumopodApiKey.trim()) ||
            sumopodModel.trim() !== (config.ai_model || "seed-2-0-mini").trim() ||
            sumopodUrl.trim() !==
              (config.ai_url || "https://ai.sumopod.com/v1/chat/completions").trim();
          const openrouterHasUnsaved =
            Boolean(aiAnalysisApiKey.trim()) ||
            aiAnalysisModel.trim() !==
              (config.ai_analysis_model || "openai/gpt-4o-mini").trim() ||
            aiAnalysisUrl.trim() !==
              (
                config.ai_analysis_url || "https://openrouter.ai/api/v1/chat/completions"
              ).trim();

          return (
            <>
              <Card className="border-slate-200 dark:border-slate-800 shadow-sm">
                <CardHeader className="p-3.5 sm:p-4 pb-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-sm md:text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <Cpu className="w-5 h-5 text-blue-600" />
                      Hermes AI & Sumopod Configuration
                    </CardTitle>
                    <AiProviderStatusBadge
                      configured={sumopodSavedConfigured}
                      apiKeyConfigured={Boolean(config.sumopod_api_key_configured)}
                      errorCount={errorSummary.sumopod?.error_count || 0}
                      onClickErrorBadge={() => handleFocusErrorLogs("sumopod")}
                    />
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Digunakan oleh Hermes AI Bot Telegram (ekstraksi teks, foto struk, voice note), OCR Web, serta fallback AI Chat & Analisis.
                  </p>
                </CardHeader>
                <CardContent className="p-3.5 sm:p-4 pt-0 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                        Sumopod API Key
                      </label>
                      <Input
                        type={showTokens ? "text" : "password"}
                        value={sumopodApiKey}
                        onChange={(e) => setSumopodApiKey(e.target.value)}
                        placeholder={config.ai_key_masked || "sk-your-sumopod-api-key"}
                        className="h-10 text-xs rounded-xl"
                      />
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                        Kosongkan jika tidak ingin mengganti API key yang sudah tersimpan
                      </span>
                    </div>

                    <div>
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                        Model AI
                      </label>
                      <div className="flex gap-2">
                        <select
                          value={sumopodModel}
                          onChange={(e) => setSumopodModel(e.target.value)}
                          className="h-10 rounded-xl border border-input bg-background px-3 text-xs font-medium focus:ring-2 focus:ring-blue-500 flex-1 min-w-0"
                        >
                          <option value="seed-2-0-mini">seed-2-0-mini (Cepat & Hemat)</option>
                          <option value="gpt-4o-mini">gpt-4o-mini</option>
                          <option value="gpt-4o">gpt-4o</option>
                          <option value="claude-3-5-sonnet">claude-3-5-sonnet</option>
                          <option value="claude-3-haiku">claude-3-haiku</option>
                        </select>
                        <Input
                          type="text"
                          value={sumopodModel}
                          onChange={(e) => setSumopodModel(e.target.value)}
                          placeholder="Custom Model"
                          className="h-10 text-xs rounded-xl w-32 sm:w-36 shrink-0"
                        />
                      </div>
                    </div>

                    <div className="md:col-span-2">
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                        Sumopod Chat Completions Endpoint URL
                      </label>
                      <Input
                        type="text"
                        value={sumopodUrl}
                        onChange={(e) => setSumopodUrl(e.target.value)}
                        placeholder="https://ai.sumopod.com/v1/chat/completions"
                        className="h-10 text-xs rounded-xl"
                      />
                    </div>
                  </div>

                  <AiProviderTestBox
                    provider="sumopod"
                    providerLabel="Hermes AI & Sumopod"
                    apiKeyConfigured={
                      Boolean(config.sumopod_api_key_configured) || Boolean(sumopodApiKey.trim())
                    }
                    maskedKey={
                      sumopodApiKey.trim()
                        ? "Diisi di form"
                        : config.ai_key_masked || "Belum diatur"
                    }
                    urlValue={sumopodUrl}
                    modelValue={sumopodModel}
                    hasUnsavedChanges={sumopodHasUnsaved}
                    isTesting={testingProvider.sumopod}
                    testResult={providerTestResult.sumopod}
                    latestError={errorSummary.sumopod?.latest_error || null}
                    errorCount={errorSummary.sumopod?.error_count || 0}
                    onRunTest={() => handleTestProviderConfig("sumopod")}
                    onViewErrorLogs={() => handleFocusErrorLogs("sumopod")}
                  />
                </CardContent>
              </Card>

              {/* 3. OpenRouter Settings */}
              <Card className="border-slate-200 dark:border-slate-800 shadow-sm">
                <CardHeader className="p-3.5 sm:p-4 pb-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-sm md:text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <Cpu className="w-5 h-5 text-emerald-600" />
                      OpenRouter Configuration
                    </CardTitle>
                    <AiProviderStatusBadge
                      configured={openrouterSavedConfigured}
                      apiKeyConfigured={Boolean(config.ai_analysis_api_key_configured)}
                      errorCount={errorSummary.openrouter?.error_count || 0}
                      onClickErrorBadge={() => handleFocusErrorLogs("openrouter")}
                    />
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Digunakan untuk Analisis Keuangan Bulanan, Pemetaan Rekening Masuk AI, dan sebagai provider pilihan pada AI Chatbot.
                  </p>
                </CardHeader>
                <CardContent className="p-3.5 sm:p-4 pt-0 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                        OpenRouter API Key
                      </label>
                      <Input
                        type={showTokens ? "text" : "password"}
                        value={aiAnalysisApiKey}
                        onChange={(e) => setAiAnalysisApiKey(e.target.value)}
                        placeholder={config.ai_analysis_key_masked || "sk-or-v1-..."}
                        className="h-10 text-xs rounded-xl"
                      />
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                        Kosongkan jika tidak ingin mengganti API key yang sudah tersimpan
                      </span>
                    </div>

                    <div>
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                        Model Default OpenRouter
                      </label>
                      <Input
                        type="text"
                        value={aiAnalysisModel}
                        onChange={(e) => setAiAnalysisModel(e.target.value)}
                        placeholder="openai/gpt-4o-mini"
                        className="h-10 text-xs rounded-xl"
                      />
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                        Gunakan format ID model OpenRouter (misal: openai/gpt-4o-mini)
                      </span>
                    </div>

                    <div className="md:col-span-2">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                          OpenRouter Chat Completions Endpoint URL
                        </label>
                        {aiAnalysisUrl.includes("classai") && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setAiAnalysisUrl("https://openrouter.ai/api/v1/chat/completions");
                              if (aiAnalysisModel === "deepseek-v4.1-flash-1017") {
                                setAiAnalysisModel("openai/gpt-4o-mini");
                              }
                            }}
                            className="h-7 px-2.5 text-[11px] rounded-lg"
                          >
                            Gunakan URL OpenRouter
                          </Button>
                        )}
                      </div>
                      <Input
                        type="text"
                        value={aiAnalysisUrl}
                        onChange={(e) => setAiAnalysisUrl(e.target.value)}
                        placeholder="https://openrouter.ai/api/v1/chat/completions"
                        className="h-10 text-xs rounded-xl"
                      />
                    </div>
                  </div>

                  <AiProviderTestBox
                    provider="openrouter"
                    providerLabel="OpenRouter"
                    apiKeyConfigured={
                      Boolean(config.ai_analysis_api_key_configured) ||
                      Boolean(aiAnalysisApiKey.trim())
                    }
                    maskedKey={
                      aiAnalysisApiKey.trim()
                        ? "Diisi di form"
                        : config.ai_analysis_key_masked || "Belum diatur"
                    }
                    urlValue={aiAnalysisUrl}
                    modelValue={aiAnalysisModel}
                    hasUnsavedChanges={openrouterHasUnsaved}
                    isTesting={testingProvider.openrouter}
                    testResult={providerTestResult.openrouter}
                    latestError={errorSummary.openrouter?.latest_error || null}
                    errorCount={errorSummary.openrouter?.error_count || 0}
                    onRunTest={() => handleTestProviderConfig("openrouter")}
                    onViewErrorLogs={() => handleFocusErrorLogs("openrouter")}
                  />
                </CardContent>
              </Card>

              <AiErrorLogPanel
                panelRef={errorLogPanelRef}
                logs={aiErrorData?.logs || []}
                summary={errorSummary}
                filterProvider={errorLogFilter}
                onFilterChange={setErrorLogFilter}
                isLoading={isAiErrorsLoading}
                isError={isAiErrorsError}
                isClearing={isClearingAiErrors}
                onRefresh={() => {
                  refetchAiErrors();
                  onRefreshConfig();
                }}
                onClearLogs={handleClearAiErrors}
              />
            </>
          );
        })()}

        {/* 4. AI Chatbot Keuangan Multi-Provider Settings */}
        <Card className="border-slate-200 dark:border-slate-800 shadow-sm">
          <CardHeader className="p-3.5 sm:p-4 pb-2.5">
            <CardTitle className="text-sm md:text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-sky-600" />
              Pengaturan AI Chatbot Keuangan (Khusus Owner)
            </CardTitle>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Tentukan provider bawaan dan daftar model yang dapat dipilih Owner langsung saat chat berlangsung.
            </p>
          </CardHeader>
          <CardContent className="p-3.5 sm:p-4 pt-0 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Provider Bawaan AI Chat
                </label>
                <select
                  value={aiChatDefaultProvider}
                  onChange={(e) =>
                    setAiChatDefaultProvider(e.target.value === "sumopod" ? "sumopod" : "openrouter")
                  }
                  className="h-10 w-full rounded-xl border border-input bg-background px-3 text-xs font-medium focus:ring-2 focus:ring-blue-500"
                >
                  <option value="openrouter">OpenRouter ({aiAnalysisModel || "openai/gpt-4o-mini"})</option>
                  <option value="sumopod">Sumopod ({sumopodModel || "seed-2-0-mini"})</option>
                </select>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  Provider awal saat membuka sesi chat baru
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Override Model Bawaan Chat (Opsional)
                </label>
                <Input
                  type="text"
                  value={aiChatDefaultModel}
                  onChange={(e) => setAiChatDefaultModel(e.target.value)}
                  placeholder="Kosongkan untuk pakai model default provider"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  Jika kosong, otomatis memakai model utama dari provider terpilih
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Pilihan Model OpenRouter di Chat
                </label>
                <Input
                  type="text"
                  value={aiChatOpenrouterModels}
                  onChange={(e) => setAiChatOpenrouterModels(e.target.value)}
                  placeholder="openai/gpt-4o-mini,google/gemini-2.5-flash,anthropic/claude-3.5-sonnet"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  Pisahkan beberapa slug model OpenRouter dengan koma
                </span>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Pilihan Model Sumopod di Chat
                </label>
                <Input
                  type="text"
                  value={aiChatSumopodModels}
                  onChange={(e) => setAiChatSumopodModels(e.target.value)}
                  placeholder="seed-2-0-mini,gpt-4o-mini,gpt-4o,claude-3-5-sonnet"
                  className="h-10 text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  Pisahkan beberapa model dengan koma
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Save Action Sticky / Float Bar */}
        <div className="flex justify-end gap-3 sticky bottom-4 bg-white/95 backdrop-blur-md p-3.5 rounded-2xl border border-slate-200 shadow-lg">
          <Button
            type="submit"
            disabled={isSaving}
            className="bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs rounded-xl px-6 h-10 gap-2 shadow-sm"
          >
            <Save className="w-4 h-4" />
            {isSaving ? "Menyimpan Pengaturan..." : "Simpan Semua Pengaturan"}
          </Button>
        </div>
          </form>
        </TabsContent>

        {/* Tab 4: Uji Coba AI */}
        <TabsContent value="ai-test" className="pt-1">
          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="p-4 md:p-5 pb-2">
              <CardTitle className="text-sm md:text-base font-semibold text-slate-800 flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-blue-600" />
                Uji Coba Prompt & Ekstraksi AI (Live)
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 md:p-5 pt-2 space-y-3">
              <p className="text-xs text-slate-500">
                Ketik teks transaksi nota/struk untuk melihat bagaimana model AI ({sumopodModel}) mem-parse barang, harga, dan kategori:
              </p>
              <div className="flex gap-2">
                <Input
                  value={aiTestText}
                  onChange={(e) => setAiTestText(e.target.value)}
                  placeholder="Contoh: Beli telur 5 tray 250rb dari Toko Sumber Makmur lunas"
                  className="text-xs rounded-xl"
                />
                <Button
                  type="button"
                  onClick={handleTestAi}
                  disabled={isAiTesting}
                  className="bg-slate-900 hover:bg-slate-800 text-white text-xs rounded-xl px-4 shrink-0 font-semibold"
                >
                  {isAiTesting ? "Menganalisis..." : "Uji Ekstraksi"}
                </Button>
              </div>

              {aiTestResult && (
                <div className="mt-3 p-3.5 bg-slate-900 text-slate-100 rounded-2xl text-xs font-mono overflow-x-auto max-h-60">
                  <pre>{JSON.stringify(aiTestResult, null, 2)}</pre>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 5: Staf & Akses Sidik Jari */}
        <TabsContent value="staff-access" className="pt-1">
          <StaffManagementSection />
        </TabsContent>
      </Tabs>
    </div>
  );
};
