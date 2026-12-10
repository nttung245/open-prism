import { type ReactNode, useId } from "react";

/** Text fields and pop-up buttons: a soft filled box that shows the accent ring on focus. */
export const INPUT =
  "h-9 w-full min-w-0 rounded-[10px] border border-transparent bg-fill px-3 text-sm text-foreground outline-none transition-[border-color,box-shadow,background-color] placeholder:text-muted/80 hover:bg-fill-strong/70 focus:border-accent focus:bg-card focus:ring-3 focus:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-50";

/** The same box for multi-line text. */
export const TEXTAREA = `${INPUT} h-auto min-h-20 py-2 leading-relaxed`;

/**
 * A label above its control, with room between them, and an optional hint below.
 * `children` gets the id to put on the control.
 */
export function Field({
  label,
  hint,
  className = "",
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  className?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      <label
        htmlFor={id}
        className="px-0.5 text-[13px] font-medium text-foreground/85"
      >
        {label}
      </label>
      {children(id)}
      {hint && <p className="px-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}
