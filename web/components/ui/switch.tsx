"use client";

/** An iOS switch. `label` names it for screen readers; show the visible label next to it. */
export function Switch({
  label,
  checked,
  disabled,
  onChange,
  size = "md",
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  size?: "sm" | "md";
}) {
  const small = size === "sm";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40 ${small ? "h-5 w-8" : "h-[31px] w-[51px]"} ${checked ? "bg-success" : "bg-fill-strong"}`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-0.5 rounded-full bg-white shadow-[0_2px_6px_rgb(0_0_0/0.2)] transition-[left] duration-200 ${small ? "size-4" : "size-[27px]"} ${checked ? (small ? "left-3.5" : "left-[22px]") : "left-0.5"}`}
      />
    </button>
  );
}
