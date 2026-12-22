"use client";

import { type ReactNode, useId } from "react";

/**
 * An iOS segmented control: one choice among a few, shown side by side. Each segment is a
 * native radio button, so arrow keys move the choice.
 */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  compact = false,
  className = "",
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (value: T) => void;
  /** Less room beside the labels, for narrow panels. */
  compact?: boolean;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset
      className={`grid auto-cols-fr grid-flow-col gap-0.5 rounded-[10px] bg-fill p-0.5 ${className}`}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label key={option.value} className="min-w-0 cursor-pointer">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={checked}
              onChange={() => onChange(option.value)}
              className="peer sr-only"
            />
            <span
              className={`inline-flex h-7 w-full min-w-0 items-center justify-center gap-1.5 rounded-lg ${compact ? "px-1" : "px-3"} text-[13px] font-medium transition-[background-color,color,box-shadow] peer-focus-visible:outline-2 peer-focus-visible:outline-accent ${checked ? "bg-card text-foreground shadow-card dark:bg-fill-strong" : "text-muted hover:text-foreground"}`}
            >
              {option.icon}
              <span className="truncate">{option.label}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
