import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { generateMyTelegramLink } from "@/lib/api";
import type { StaffTelegramLinkResponse } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { TelegramIcon } from "@/components/ui/TelegramIcon";
import { CheckCircle2, Copy, ExternalLink, RefreshCw } from "lucide-react";
import { toast } from "sonner";

interface TelegramConnectDialogProps {
  isOpen: boolean;
  onClose: () => void;
  staffName?: string | null;
  telegramConnected?: boolean;
  telegramUsername?: string | null;
  onRefreshStatus: () => void;
}

export const TelegramConnectDialog: React.FC<TelegramConnectDialogProps> = ({
  isOpen,
  onClose,
  staffName,
  telegramConnected = false,
  telegramUsername,
  onRefreshStatus,
}) => {
  const [linkData, setLinkData] = useState<StaffTelegramLinkResponse | null>(null);

  const linkMutation = useMutation({
    mutationFn: () => generateMyTelegramLink(),
    onSuccess: (data) => {
      setLinkData(data);
      toast.success("Link koneksi Telegram dibuat. Silakan buka Bot Telegram dan tekan Start.");
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal membuat link koneksi Telegram.");
    },
  });

  const handleCopy = (val: string, label: string) => {
    navigator.clipboard.writeText(val);
    toast.success(`${label} disalin.`);
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold">
            <TelegramIcon className="w-5 h-5 text-sky-600" />
            Koneksi Bot Telegram · {staffName || "Staf"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Setiap pegawai wajib terhubung ke Bot Telegram agar menerima bukti &amp; notifikasi setiap inputan.
          </DialogDescription>
        </DialogHeader>

        {telegramConnected ? (
          <div className="p-4 rounded-xl border border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)] text-xs text-[var(--signal-cleared)] flex items-start gap-2.5">
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Akun Telegram Sudah Terhubung</p>
              <p className="mt-0.5">
                {telegramUsername ? `Terhubung ke @${telegramUsername}` : "Telegram ID aktif"}. Semua notifikasi inputan akan dikirim ke chat Anda.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {!linkData ? (
              <Button
                type="button"
                disabled={linkMutation.isPending}
                onClick={() => linkMutation.mutate()}
                className="w-full min-h-[44px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white text-xs font-semibold gap-2"
              >
                <TelegramIcon className="w-4 h-4" />
                {linkMutation.isPending
                  ? "Menyiapkan Link..."
                  : "Buat Link Koneksi Bot Telegram"}
              </Button>
            ) : (
              <div className="p-3.5 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] space-y-2.5 text-xs">
                {linkData.deep_link ? (
                  <a
                    href={linkData.deep_link}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full min-h-[44px] rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-semibold flex items-center justify-center gap-2 px-3"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Buka Bot @{linkData.bot_username} &amp; Tekan Start
                  </a>
                ) : (
                  <p className="text-[11px] text-[var(--ledger-muted)]">
                    Buka Bot Telegram toko Anda lalu kirim perintah di bawah ini:
                  </p>
                )}

                <div className="p-2.5 rounded-lg bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] flex items-center justify-between gap-2">
                  <code className="text-[11px] font-mono break-all text-[var(--ledger-ink)]">
                    {linkData.command}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleCopy(linkData.command, "Perintah /start")}
                    className="h-8 px-2 text-[11px] shrink-0 gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    Salin
                  </Button>
                </div>

                {linkData.deep_link && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleCopy(linkData.deep_link!, "Link Telegram")}
                    className="w-full h-9 rounded-xl text-xs gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Salin Link Koneksi
                  </Button>
                )}

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={onRefreshStatus}
                  className="w-full min-h-[40px] rounded-xl text-xs font-semibold gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Saya Sudah Tekan Start — Cek Status
                </Button>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Tutup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
