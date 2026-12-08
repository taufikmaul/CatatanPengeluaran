import React, { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

export type QtyStepperTone = "default" | "brand" | "cleared" | "warning" | "danger";
export type QtyStepperSize = "default" | "lg";

export interface QtyStepperInputProps {
  id?: string;
  ariaLabel: string;
  value: number | null;
  onChange: (nextVal: number | null) => void;
  min?: number | null;
  max?: number | null;
  step?: number;
  precision?: number;
  allowNull?: boolean;
  allowDecimal?: boolean;
  disabled?: boolean;
  placeholder?: string;
  accentTone?: QtyStepperTone;
  size?: QtyStepperSize;
  formatValue?: (val: number) => string;
  className?: string;
  inputClassName?: string;
}

function roundToPrecision(val: number, precision: number): number {
  const factor = 10 ** precision;
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function defaultFormatNumber(val: number, precision: number): string {
  const rounded = roundToPrecision(val, precision);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function sanitizeNumberText(raw: string, allowDecimal: boolean, allowNegative: boolean): string {
  const normalized = raw.replace(",", ".");
  let seenDot = false;
  let out = "";

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch >= "0" && ch <= "9") {
      out += ch;
    } else if (ch === "-" && allowNegative && i === 0 && out.length === 0) {
      out += ch;
    } else if (ch === "." && allowDecimal && !seenDot) {
      seenDot = true;
      out += ch;
    }
  }
  return out;
}

function parseNumericText(raw: string, precision: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "-" || trimmed === "-.") {
    return null;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return roundToPrecision(num, precision);
}

function clampValue(val: number, min: number | null, max: number | null): number {
  let next = val;
  if (min !== null && next < min) next = min;
  if (max !== null && next > max) next = max;
  return next;
}

const TONE_CLASSES: Record<QtyStepperTone, string> = {
  default: "border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]",
  brand: "border-[var(--brand-accent)] bg-[var(--brand-soft)]/55",
  cleared: "border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)]/55",
  warning: "border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)]/55",
  danger: "border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)]/55",
};

const BUTTON_DIVIDER_CLASSES: Record<QtyStepperTone, string> = {
  default: "border-[var(--ledger-hairline)]",
  brand: "border-[var(--brand-soft-border)]",
  cleared: "border-[var(--signal-cleared-border)]",
  warning: "border-[var(--signal-dp-border)]",
  danger: "border-[var(--signal-unpaid-border)]",
};

/**
 * Standar global komponen stepper kuantitas (- 0 +) yang mendukung integer, desimal,
 * nilai opsional (null), batas min/max (termasuk negatif), dan target sentuh >= 44px.
 */
export const QtyStepperInput: React.FC<QtyStepperInputProps> = ({
  id,
  ariaLabel,
  value,
  onChange,
  min = 0,
  max = null,
  step = 1,
  precision = 2,
  allowNull = false,
  allowDecimal = false,
  disabled = false,
  placeholder = "0",
  accentTone = "default",
  size = "default",
  formatValue,
  className,
  inputClassName,
}) => {
  const allowNegative = min === null || min < 0;
  const formatNum = (num: number) =>
    formatValue ? formatValue(num) : defaultFormatNumber(num, precision);

  const [textVal, setTextVal] = useState<string>(() =>
    value === null ? "" : formatNum(value)
  );
  const isFocusedRef = useRef(false);

  useEffect(() => {
    if (!isFocusedRef.current) {
      setTextVal(value === null ? "" : formatNum(value));
    }
  }, [value, precision]);

  const handleStep = (direction: -1 | 1) => {
    if (disabled) return;
    const delta = direction * step;

    if (value === null) {
      const seed = direction > 0 ? Math.max(min ?? 0, step) : Math.max(min ?? 0, 0);
      const next = roundToPrecision(clampValue(seed, min, max), precision);
      setTextVal(formatNum(next));
      onChange(next);
      return;
    }

    const next = roundToPrecision(clampValue(value + delta, min, max), precision);
    setTextVal(formatNum(next));
    onChange(next);
  };

  const handleInputChange = (raw: string) => {
    const cleaned = sanitizeNumberText(raw, allowDecimal, allowNegative);
    setTextVal(cleaned);

    const parsed = parseNumericText(cleaned, precision);
    if (parsed !== null) {
      const clamped = clampValue(parsed, min, max);
      onChange(clamped);
      return;
    }

    if (cleaned === "") {
      if (allowNull) {
        onChange(null);
      } else {
        onChange(clampValue(0, min, max));
      }
    }
  };

  const handleInputBlur = () => {
    isFocusedRef.current = false;
    const parsed = parseNumericText(textVal, precision);
    if (parsed === null) {
      if (allowNull) {
        setTextVal("");
        onChange(null);
      } else {
        const fallback = roundToPrecision(clampValue(0, min, max), precision);
        setTextVal(formatNum(fallback));
        onChange(fallback);
      }
      return;
    }

    const clamped = roundToPrecision(clampValue(parsed, min, max), precision);
    setTextVal(formatNum(clamped));
    onChange(clamped);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      handleStep(1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      handleStep(-1);
    }
  };

  const isAtMin =
    min !== null &&
    (value === null ? !allowNull && 0 <= min : value <= min);
  const isAtMax = max !== null && value !== null && value >= max;

  const heightClass = size === "lg" ? "h-12" : "h-11";
  const buttonSizeClass = size === "lg" ? "min-h-[48px] min-w-[48px] w-12" : "min-h-[44px] min-w-[44px] w-11";
  const isZeroValue = value === 0;

  return (
    <div
      className={cn(
        "flex items-center rounded-xl border overflow-hidden transition-colors focus-within:ring-2 focus-within:ring-[var(--brand-accent-ink)] focus-within:border-[var(--brand-accent-ink)]",
        heightClass,
        TONE_CLASSES[accentTone],
        disabled && "opacity-70",
        className
      )}
    >
      <button
        type="button"
        onClick={() => handleStep(-1)}
        disabled={disabled || isAtMin}
        aria-label={`Kurangi ${ariaLabel}`}
        className={cn(
          "ledger-press flex items-center justify-center shrink-0 border-r text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-accent-ink)]",
          buttonSizeClass,
          BUTTON_DIVIDER_CLASSES[accentTone]
        )}
      >
        <Minus className="w-4 h-4" />
      </button>

      <input
        id={id}
        type="text"
        inputMode={allowDecimal || allowNegative ? "decimal" : "numeric"}
        pattern={
          allowNegative
            ? allowDecimal
              ? "-?[0-9]*[.,]?[0-9]*"
              : "-?[0-9]*"
            : allowDecimal
            ? "[0-9]*[.,]?[0-9]*"
            : "[0-9]*"
        }
        enterKeyHint="done"
        aria-label={ariaLabel}
        disabled={disabled}
        value={textVal}
        placeholder={placeholder}
        onFocus={(e) => {
          isFocusedRef.current = true;
          e.currentTarget.select();
        }}
        onBlur={handleInputBlur}
        onKeyDown={handleKeyDown}
        onChange={(e) => handleInputChange(e.target.value)}
        className={cn(
          "w-full min-w-[40px] h-full px-1.5 bg-transparent text-center font-mono text-base font-bold tabular-nums placeholder:text-xs placeholder:font-sans placeholder:font-normal placeholder:text-[var(--ledger-muted)] focus:outline-none",
          isZeroValue ? "text-[var(--ledger-muted)]" : "text-[var(--ledger-ink)]",
          inputClassName
        )}
      />

      <button
        type="button"
        onClick={() => handleStep(1)}
        disabled={disabled || isAtMax}
        aria-label={`Tambah ${ariaLabel}`}
        className={cn(
          "ledger-press flex items-center justify-center shrink-0 border-l text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand-accent-ink)]",
          buttonSizeClass,
          BUTTON_DIVIDER_CLASSES[accentTone]
        )}
      >
        <Plus className="w-4 h-4" />
      </button>
    </div>
  );
};

export const QtyStepper = QtyStepperInput;
