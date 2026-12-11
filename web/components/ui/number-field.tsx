"use client";

import { useState } from "react";

export function NumberField({
  label,
  value,
  min,
  max,
  unit,
  step,
  title,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  /** Allowed increments; any value when absent. */
  step?: number;
  /** Tooltip; the label and the accepted range when absent. */
  title?: string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(value);
  // As wide as the longest accepted whole number, or the text when longer (such as 137.625).
  const width = Math.max(String(max).length, shown.length) + 0.5;
  return (
    <label
      className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-lg border border-transparent bg-fill px-2 text-xs text-muted transition-[border-color,box-shadow] hover:bg-fill-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20"
      title={title ?? `${label} (${min}–${max} ${unit})`}
    >
      <input
        aria-label={label}
        type="number"
        inputMode={step === 1 ? "numeric" : "decimal"}
        required
        min={min}
        max={max}
        step={step ?? "any"}
        disabled={disabled}
        value={shown}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => {
          if (draft !== null && event.currentTarget.validity.valid) {
            onCommit(event.currentTarget.valueAsNumber);
          }
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (event.currentTarget.reportValidity())
              event.currentTarget.blur();
          } else if (event.key === "Escape" && draft !== null) {
            event.preventDefault();
            setDraft(null);
          }
        }}
        style={{ width: `${width}ch` }}
        className="bg-transparent text-right text-foreground tabular-nums outline-none [appearance:textfield] disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="whitespace-nowrap tabular-nums">
        {unit}
      </span>
    </label>
  );
}
