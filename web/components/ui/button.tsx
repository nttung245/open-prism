import type { ComponentPropsWithRef } from "react";

type Variant = "primary" | "secondary" | "tinted" | "ghost" | "danger";
type Size = "sm" | "md";

const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-accent text-on-accent shadow-sm hover:brightness-110 active:brightness-95 disabled:opacity-40",
  secondary:
    "bg-fill text-foreground hover:bg-fill-strong active:bg-fill-strong disabled:opacity-40",
  tinted:
    "bg-accent/12 text-accent hover:bg-accent/18 active:bg-accent/22 disabled:opacity-40",
  ghost: "text-accent hover:bg-fill disabled:opacity-40",
  danger:
    "bg-danger/10 text-danger hover:bg-danger/16 active:bg-danger/20 disabled:opacity-40",
};

const SIZES: Record<Size, string> = {
  sm: "h-7 gap-1 px-3 text-[13px]",
  md: "h-8.5 gap-1.5 px-3.5 text-sm",
};

/** Capsule buttons, as in iOS: filled (primary), gray, tinted, plain (ghost) and destructive. */
export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ComponentPropsWithRef<"button"> & {
  variant?: Variant;
  size?: Size;
}) {
  return (
    <button
      type={type}
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-medium whitespace-nowrap transition-[background-color,filter,opacity] select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...props}
    />
  );
}

/** A round button holding one icon; `label` is announced and shown as a tooltip. */
export function IconButton({
  label,
  className = "",
  type = "button",
  ...props
}: ComponentPropsWithRef<"button"> & { label: string }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 aria-pressed:bg-accent/12 aria-pressed:text-accent aria-expanded:bg-fill aria-expanded:text-foreground ${className}`}
      {...props}
    />
  );
}
