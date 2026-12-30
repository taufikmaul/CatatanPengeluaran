import React from "react";
import { cn } from "@/lib/utils";
import type { CatalogViewMode } from "@/hooks/useCatalogSimpleMode";

interface ViewModeToggleProps {
  mode: CatalogViewMode;
  onChange: (next: CatalogViewMode) => void;
  className?: string;
}

export const ViewModeToggle: React.FC<ViewModeToggleProps> = ({
  mode,
  onChange,
  className,
}) => {
  return (
    <div
      role="group"
      aria-label="Mode tampilan katalog"
      className={cn(
        "inline-flex items-center rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] p-0.5 shrink-0",
        className
      )}
    >
      <button
        type="button"
        aria-pressed={mode === "simple"}
        onClick={() => onChange("simple")}
        className={cn(
          "min-h-[36px] sm:min-h-[28px] px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          mode === "simple"
            ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs"
            : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
        )}
      >
        Simple
      </button>
      <button
        type="button"
        aria-pressed={mode === "full"}
        onClick={() => onChange("full")}
        className={cn(
          "min-h-[36px] sm:min-h-[28px] px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          mode === "full"
            ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs"
            : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
        )}
      >
        Lengkap
      </button>
    </div>
  );
};
