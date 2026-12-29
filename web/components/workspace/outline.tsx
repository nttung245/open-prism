"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Heading } from "@/lib/api/types/Heading";
import {
  type CursorPosition,
  headingAt,
  headingKey,
  nestHeadings,
  visibleItems,
} from "@/lib/workspace/outline";

/** The headings of the document. Choosing one shows it in the editor. */
export function Outline({
  headings,
  error,
  cursor,
  onSelect,
  switcher,
}: {
  /** `null` until loaded. */
  headings: readonly Heading[] | null;
  error: string | null;
  cursor: CursorPosition;
  onSelect: (heading: Heading) => void;
  /** Shown in the header: the choice between this panel and the files. */
  switcher: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const items = useMemo(() => nestHeadings(headings ?? []), [headings]);
  const visible = useMemo(
    () => visibleItems(items, collapsed),
    [items, collapsed],
  );
  const position = useSyncExternalStore(
    cursor.subscribe,
    () => headingAt(items, cursor.path, cursor.line),
    () => -1,
  );
  // Inside a collapsed heading, that heading is the current one.
  const current = visible.findLast((item) => item.index <= position)?.index;
  const currentRow = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the current heading.
  useEffect(() => {
    currentRow.current?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const toggle = (key: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2">
        {switcher}
      </div>
      <nav
        className="min-h-0 flex-1 overflow-auto p-1"
        aria-label="Document outline"
      >
        {error ? (
          <p className="p-2 text-xs text-danger">{error}</p>
        ) : headings === null ? (
          <p className="p-2 text-xs text-muted">Loading…</p>
        ) : items.length === 0 ? (
          <p className="p-2 text-xs text-muted">
            No headings yet. Chapters and sections of the main file, and of the
            files it includes, show here.
          </p>
        ) : (
          <ul>
            {visible.map((item) => {
              const key = headingKey(item);
              const open = !collapsed.has(key);
              const active = item.index === current && position >= 0;
              const title = item.title || "Untitled";
              return (
                <li key={item.index}>
                  <div
                    ref={active ? currentRow : undefined}
                    className={`flex items-center rounded-lg text-[13px] transition-colors ${
                      active
                        ? "bg-accent/12 text-accent"
                        : item.depth === 0
                          ? "text-foreground hover:bg-fill"
                          : "text-muted hover:bg-fill hover:text-foreground"
                    }`}
                    style={{ paddingLeft: `${item.depth * 12}px` }}
                  >
                    {item.hasChildren ? (
                      <button
                        type="button"
                        aria-label={`${open ? "Collapse" : "Expand"} ${title}`}
                        aria-expanded={open}
                        onClick={() => toggle(key)}
                        className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-fill-strong focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        {open ? (
                          <ChevronDown className="size-3.5" />
                        ) : (
                          <ChevronRight className="size-3.5" />
                        )}
                      </button>
                    ) : (
                      <span aria-hidden="true" className="size-6 shrink-0" />
                    )}
                    <button
                      type="button"
                      title={`${item.number ? `${item.number} ` : ""}${title}\n${item.file}:${item.line}`}
                      aria-current={active ? "location" : undefined}
                      onClick={() => onSelect(item)}
                      className={`min-w-0 flex-1 truncate rounded-md py-1 pr-2 text-left focus-visible:outline-2 focus-visible:outline-accent ${item.depth === 0 ? "font-medium" : ""}`}
                    >
                      {item.number && (
                        <>
                          <span className="mr-0.5 tabular-nums opacity-70">
                            {item.number}
                          </span>{" "}
                        </>
                      )}
                      {title}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </nav>
    </div>
  );
}
