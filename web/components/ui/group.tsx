import type { ReactNode } from "react";

/**
 * iOS Settings layout: a titled section holding one or more rounded groups, with a footnote
 * under them.
 */
export function Section({
  id,
  title,
  description,
  actions,
  children,
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="flex scroll-mt-20 flex-col gap-3">
      <div className="flex items-end justify-between gap-3 px-1">
        <div className="min-w-0">
          <h2 className="text-[19px] font-semibold tracking-tight">{title}</h2>
          {description && (
            <p className="mt-1 text-[13px] leading-relaxed text-muted">
              {description}
            </p>
          )}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A rounded card; its rows are divided by inset lines. */
export function Group({
  children,
  className = "",
  as: Tag = "div",
  ...rest
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "ul";
  "aria-labelledby"?: string;
  "aria-label"?: string;
}) {
  return (
    <Tag
      {...rest}
      className={`flex flex-col rounded-2xl bg-card shadow-card [&>*+*]:border-t [&>*+*]:border-border ${className}`}
    >
      {children}
    </Tag>
  );
}

/** One row of a group: a title (and detail line) on the left, controls on the right. */
export function Row({
  title,
  detail,
  icon,
  children,
  as: Tag = "div",
  className = "",
}: {
  title: ReactNode;
  detail?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
  as?: "div" | "li";
  className?: string;
}) {
  return (
    <Tag
      className={`flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 ${className}`}
    >
      {icon}
      {/* At least 8rem wide: controls that do not fit beside the title move under it. */}
      <div className="min-w-32 flex-1">
        <div className="text-[15px] leading-snug">{title}</div>
        {detail && (
          <div className="mt-0.5 truncate text-[13px] text-muted">{detail}</div>
        )}
      </div>
      {children && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {children}
        </div>
      )}
    </Tag>
  );
}

/** A colored rounded square holding an icon, as in front of iOS Settings rows. */
export function RowIcon({
  children,
  className = "bg-accent",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`flex size-7 shrink-0 items-center justify-center rounded-[8px] text-white [&>svg]:size-4 ${className}`}
    >
      {children}
    </span>
  );
}
