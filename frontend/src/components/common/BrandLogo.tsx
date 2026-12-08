import React from "react";
import { cn } from "@/lib/utils";

export interface BrandMarkProps {
  size?: number;
  variant?: "solid" | "outline" | "mono";
  className?: string;
}

/**
 * Geometric Monogram CK + Lembar Kerja mark for Catatan Kerja.
 * Drawn on a 32x32 integer grid so it remains crisp from 16px favicons to 48px seals.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 36,
  variant = "solid",
  className,
}) => {
  const isMono = variant === "mono";
  const isOutline = variant === "outline";

  const sheetFill = isMono
    ? "#181C24"
    : isOutline
    ? "transparent"
    : "var(--brand-accent)";

  const sheetStroke = isOutline ? "var(--brand-accent-ink)" : "none";

  const foldFill = isMono
    ? "#64748B"
    : isOutline
    ? "var(--brand-soft)"
    : "#56B896";

  const inkStroke = isMono
    ? "#FFFFFF"
    : isOutline
    ? "var(--brand-accent-ink)"
    : "#FFFDF9";

  const baselineStroke = isMono
    ? "#CBD5E1"
    : isOutline
    ? "var(--brand-accent-ink)"
    : "#9CE2C6";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Logo Catatan Kerja"
      className={cn("shrink-0 select-none", className)}
    >
      <path
        d="M5 3H21L27 9V27C27 28.1046 26.1046 29 25 29H5C3.89543 29 3 28.1046 3 27V5C3 3.89543 3.89543 3 5 3Z"
        fill={sheetFill}
        stroke={sheetStroke}
        strokeWidth={isOutline ? 1.75 : 0}
      />
      <path
        d="M21 3V7.5C21 8.32843 21.6716 9 22.5 9H27L21 3Z"
        fill={foldFill}
      />
      <path
        d="M14.5 12.4C13.7 11.6 12.6 11.2 11.4 11.2C9.1 11.2 7.6 13.2 7.6 16.5C7.6 19.8 9.1 21.8 11.4 21.8C12.6 21.8 13.7 21.4 14.5 20.6"
        stroke={inkStroke}
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M17.3 11.2V21.8M22.8 11.2L17.6 16.6L23.1 21.8"
        stroke={inkStroke}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.6 25.1H22.8"
        stroke={baselineStroke}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
};

export interface BrandLockupProps {
  subtitle?: string;
  size?: "sm" | "md" | "lg";
  showSubtitle?: boolean;
  variant?: "solid" | "outline" | "mono";
  className?: string;
}

export const BrandLockup: React.FC<BrandLockupProps> = ({
  subtitle = "Operasional & Pembukuan",
  size = "md",
  showSubtitle = true,
  variant = "solid",
  className,
}) => {
  const iconSize = size === "sm" ? 28 : size === "lg" ? 42 : 36;
  const titleClass =
    size === "sm"
      ? "text-xs font-bold"
      : size === "lg"
      ? "text-base font-extrabold"
      : "text-sm font-bold";
  const subClass =
    size === "sm"
      ? "text-[10px]"
      : size === "lg"
      ? "text-xs"
      : "text-[11px]";

  return (
    <div className={cn("inline-flex items-center gap-2.5 min-w-0", className)}>
      <BrandMark size={iconSize} variant={variant} />
      <div className="flex min-w-0 flex-col leading-tight">
        <span
          className={cn(
            "truncate tracking-tight text-[var(--ledger-ink)]",
            titleClass
          )}
        >
          Catatan Kerja
        </span>
        {showSubtitle && subtitle && (
          <span
            className={cn(
              "truncate font-medium text-[var(--ledger-muted)]",
              subClass
            )}
          >
            {subtitle}
          </span>
        )}
      </div>
    </div>
  );
};
