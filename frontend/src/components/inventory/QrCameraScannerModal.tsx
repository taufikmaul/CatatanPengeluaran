import React, { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertCircle, Camera, QrCode, ArrowRight } from "lucide-react";

interface QrCameraScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDetectedToken: (qrToken: string) => void;
}

function extractRackToken(rawValue: string): string | null {
  const cleaned = (rawValue || "").trim();
  if (!cleaned) return null;
  const match = cleaned.match(/\/stok-bahan\/rak\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  if (/^[a-f0-9]{12,64}$/i.test(cleaned)) return cleaned;
  return null;
}

export const QrCameraScannerModal: React.FC<QrCameraScannerModalProps> = ({
  isOpen,
  onClose,
  onDetectedToken,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState("");
  const [detectorSupported, setDetectorSupported] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId: number | null = null;

    const DetectorClass = (window as any).BarcodeDetector;
    if (!DetectorClass) {
      setDetectorSupported(false);
    } else {
      setDetectorSupported(true);
    }

    async function startCamera() {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("Browser tidak mendukung akses kamera langsung. Gunakan kamera bawaan HP atau tempel link QR di bawah.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        if (DetectorClass) {
          const detector = new DetectorClass({ formats: ["qr_code"] });
          const scanLoop = async () => {
            if (cancelled) return;
            try {
              if (videoRef.current && videoRef.current.readyState >= 2) {
                const codes = await detector.detect(videoRef.current);
                for (const c of codes || []) {
                  const token = extractRackToken(c.rawValue || "");
                  if (token) {
                    onDetectedToken(token);
                    onClose();
                    return;
                  }
                }
              }
            } catch {
              // Abaikan frame error
            }
            rafId = requestAnimationFrame(scanLoop);
          };
          rafId = requestAnimationFrame(scanLoop);
        }
      } catch {
        setCameraError("Izin kamera ditolak atau tidak tersedia. Pastikan mengakses via HTTPS atau tempel link/kode QR di bawah.");
      }
    }

    startCamera();

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [isOpen, onClose, onDetectedToken]);

  const handleManualOpen = (e: React.FormEvent) => {
    e.preventDefault();
    const token = extractRackToken(manualInput);
    if (!token) {
      setCameraError("Link atau token QR rak tidak valid.");
      return;
    }
    onDetectedToken(token);
    onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold">
            <QrCode className="w-5 h-5 text-[var(--brand-accent-ink)]" />
            Scan QR Rak / Display
          </DialogTitle>
          <DialogDescription className="text-xs">
            Arahkan kamera ke stiker QR di rak untuk langsung membuka kartu stok &amp; transaksi.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {!cameraError ? (
            <div className="relative rounded-xl overflow-hidden bg-slate-950 aspect-square max-h-72 w-full flex items-center justify-center border border-[color:var(--ledger-hairline)]">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              <div className="pointer-events-none absolute inset-10 border-2 border-white/70 rounded-2xl" />
              {!detectorSupported && (
                <div className="absolute bottom-2 inset-x-2 p-2 rounded-lg bg-slate-900/85 text-[11px] text-white text-center">
                  Browser ini belum mendukung auto-scan QR di web; gunakan kamera HP bawaan atau tempel token di bawah.
                </div>
              )}
            </div>
          ) : (
            <div className="p-3 rounded-xl border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] text-xs text-[var(--signal-dp)] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{cameraError}</span>
            </div>
          )}

          <form onSubmit={handleManualOpen} className="space-y-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
            <label className="text-xs font-semibold text-[var(--ledger-ink)] flex items-center gap-1.5">
              <Camera className="w-3.5 h-3.5 text-[var(--ledger-muted)]" />
              Atau tempel URL / Token QR Rak
            </label>
            <div className="flex gap-2">
              <Input
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="https://.../stok-bahan/rak/..."
                className="h-10 rounded-xl text-xs"
              />
              <Button type="submit" className="h-10 rounded-xl px-3 bg-[var(--brand-accent)] text-white shrink-0">
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
};
