import React from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface UseDirtyCloseConfirmResult {
  confirmOpen: boolean;
  setConfirmOpen: React.Dispatch<React.SetStateAction<boolean>>;
  requestClose: () => void;
  confirmDiscard: () => void;
  cancelDiscard: () => void;
}

/**
 * Menjaga penutupan dialog form: jika form masih kosong/pristine langsung tutup,
 * tetapi jika sudah ada isian atau perubahan yang belum disimpan, tampilkan konfirmasi.
 */
export function useDirtyCloseConfirm(
  isDirty: boolean,
  onConfirmClose: () => void
): UseDirtyCloseConfirmResult {
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  const requestClose = React.useCallback(() => {
    if (!isDirty) {
      onConfirmClose();
      return;
    }
    setConfirmOpen(true);
  }, [isDirty, onConfirmClose]);

  const confirmDiscard = React.useCallback(() => {
    setConfirmOpen(false);
    onConfirmClose();
  }, [onConfirmClose]);

  const cancelDiscard = React.useCallback(() => {
    setConfirmOpen(false);
  }, []);

  return {
    confirmOpen,
    setConfirmOpen,
    requestClose,
    confirmDiscard,
    cancelDiscard,
  };
}

export interface DirtyCloseConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirmDiscard: () => void;
  onCancel?: () => void;
  title?: string;
  description?: string;
}

export const DirtyCloseConfirmDialog: React.FC<DirtyCloseConfirmDialogProps> = ({
  open,
  onOpenChange,
  onConfirmDiscard,
  onCancel,
  title = "Tutup Form & Buang Perubahan?",
  description = "Form ini sudah memiliki isian yang belum disimpan. Yakin ingin menutup tanpa menyimpan?",
}) => {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="z-[95] w-[calc(100vw-1rem)] sm:max-w-md rounded-xl border border-border bg-background p-4 sm:p-5 shadow-xl">
        <DialogHeader className="text-left space-y-1.5">
          <DialogTitle className="text-base font-bold text-foreground flex items-center gap-2 pr-6">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>{title}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
            {description}
          </DialogDescription>
        </DialogHeader>

        <DialogFooter className="pt-3 border-t border-border/70 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onCancel?.();
              onOpenChange(false);
            }}
            className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold rounded-lg"
          >
            Lanjutkan Mengisi
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={onConfirmDiscard}
            className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white"
          >
            Tutup &amp; Buang
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
