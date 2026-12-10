"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { BackButton } from "./back-button";

/**
 * A settings-style page, as iOS lays it out: a translucent bar with the Back button, a large
 * title that moves into the bar once it scrolls away, and grouped sections below.
 */
export function Page({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const element = heading.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => setCompact(!entry.isIntersecting),
      { rootMargin: "-48px 0px 0px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="flex min-h-full flex-col">
      <div
        className={`glass sticky top-0 z-20 border-b transition-colors ${compact ? "border-border" : "border-transparent"}`}
      >
        <div className="mx-auto grid h-12 w-full max-w-3xl grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 sm:px-5">
          <BackButton className="justify-self-start" />
          <span
            aria-hidden="true"
            className={`truncate text-[15px] font-semibold transition-opacity ${compact ? "opacity-100" : "opacity-0"}`}
          >
            {title}
          </span>
          <div className="flex items-center justify-self-end gap-1">
            {actions}
          </div>
        </div>
      </div>
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-10 px-4 pt-4 pb-20 sm:px-6">
        <header className="px-1">
          <h1
            ref={heading}
            className="text-[32px] leading-tight font-bold tracking-tight"
          >
            {title}
          </h1>
          {description && (
            <p className="mt-1 text-[15px] text-muted">{description}</p>
          )}
        </header>
        {children}
      </main>
    </div>
  );
}
