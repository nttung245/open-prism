"use client";

import { useState } from "react";

export function NumberField({
  label,
  value,
  min,
  max,
  unit,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label
      className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-lg border border-transparent bg-fill px-2 text-xs text-muted transition-[border-color,box-shadow] hover:bg-fill-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20"
      title={`${label} (${min}–${max} ${unit})`}
    >
      <input
        aria-label={label}
        type="number"
        inputMode="decimal"
        required
        min={min}
        max={max}
        step="any"
        disabled={disabled}
        value={draft ?? value}
        onChange={(event) => setDraft(event.currentTarget.value)}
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
        className="w-[4ch] bg-transparent text-right text-foreground tabular-nums outline-none [appearance:textfield] disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true">{unit}</span>
    </label>
  );
}
