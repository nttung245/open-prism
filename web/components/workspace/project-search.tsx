"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Regex,
  Search,
  WholeWord,
  X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { IconButton } from "@/components/ui/button";
import { INPUT } from "@/components/ui/field";
import { ApiError, apiJson, errorMessage } from "@/lib/api/client";
import type { SearchMatch } from "@/lib/api/types/SearchMatch";
import type { SearchResults } from "@/lib/api/types/SearchResults";
import { basename, dirname } from "@/lib/files/paths";
import {
  describeResults,
  type ProjectQuery,
  searchUrl,
} from "@/lib/workspace/project-search";

/** Wait this long after a key press: a search per letter would only flicker. */
const TYPING_PAUSE_MS = 200;

const OPTIONS = [
  { name: "caseSensitive", label: "Match case", Icon: CaseSensitive },
  { name: "wholeWord", label: "Match whole word", Icon: WholeWord },
  { name: "regexp", label: "Use regular expression", Icon: Regex },
] as const;

/** Finds text in every file of the project. Choosing a result shows it in the editor. */
export function ProjectSearch({
  projectId,
  initial,
  focusRequest,
  onQuery,
  onSelect,
  onClose,
}: {
  projectId: string;
  /** Read when the panel opens and at every new `focusRequest`. */
  initial: () => ProjectQuery;
  /** Increases when the user asks for the search again: back to the field. */
  focusRequest: number;
  /** Called with every change, for the next time the panel opens. */
  onQuery: (query: ProjectQuery) => void;
  onSelect: (path: string, match: SearchMatch) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initial);
  const [settled, setSettled] = useState(query);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when asked again.
  useEffect(() => {
    setQuery(initial());
    input.current?.focus();
    // After React has put the new text in the field.
    requestAnimationFrame(() => input.current?.select());
  }, [focusRequest]);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const change = (changes: Partial<ProjectQuery>) => {
    const next = { ...query, ...changes };
    setQuery(next);
    onQuery(next);
  };

  const search = useQuery({
    queryKey: ["search", projectId, settled],
    queryFn: ({ signal }) =>
      apiJson<SearchResults>(searchUrl(projectId, settled), { signal }),
    enabled: settled.text !== "",
    // The last results stay while the next ones load.
    placeholderData: keepPreviousData,
    // A broken pattern stays broken.
    retry: (count, error) =>
      count < 1 && !(error instanceof ApiError && error.status === 400),
  });
  const invalid =
    search.error instanceof ApiError && search.error.code === "invalid_pattern";
  const results =
    query.text === "" || search.error ? null : (search.data ?? null);

  const status =
    query.text === "" || settled.text === ""
      ? ""
      : invalid
        ? `Invalid pattern: ${errorMessage(search.error)}`
        : search.error
          ? errorMessage(search.error)
          : results
            ? describeResults(results)
            : "Searching…";

  const toggle = (path: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const matchButtons = () =>
    Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>("[data-match]") ?? [],
    );

  const onKeyDown = (event: KeyboardEvent) => {
    // Typing with an input method: these keys belong to the composed text.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter" && event.target === input.current) {
      event.preventDefault();
      matchButtons()[0]?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const stops = [input.current, ...matchButtons()];
      const at = stops.indexOf(document.activeElement as HTMLButtonElement);
      if (at === -1) return;
      event.preventDefault();
      stops[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys of the controls inside.
    <div className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      <search
        aria-label="Search the project"
        className="flex shrink-0 flex-col gap-1 border-b border-border px-2 pt-1 pb-1.5"
      >
        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted"
            />
            <input
              ref={input}
              type="text"
              value={query.text}
              onChange={(event) => change({ text: event.target.value })}
              placeholder="Search all files"
              aria-label="Search all files"
              aria-invalid={invalid}
              autoComplete="off"
              spellCheck={false}
              className={`${INPUT} h-7! rounded-lg! pr-2! pl-7! text-[13px] aria-invalid:border-danger aria-invalid:ring-danger/20`}
            />
          </div>
          <IconButton
            label="Close the search"
            title="Close the search (Escape)"
            className="size-7!"
            onClick={onClose}
          >
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="flex items-start gap-0.5">
          <p
            aria-live="polite"
            className={`min-w-0 flex-1 self-center px-1 text-[11px] leading-tight wrap-break-word ${search.error ? "text-danger" : "text-muted"}`}
          >
            {status}
          </p>
          {OPTIONS.map(({ name, label, Icon }) => (
            <IconButton
              key={name}
              label={label}
              aria-pressed={query[name]}
              className="size-6! rounded-md!"
              onClick={() => change({ [name]: !query[name] })}
            >
              <Icon className="size-4" />
            </IconButton>
          ))}
        </div>
      </search>
      <section
        ref={list}
        aria-label="Search results"
        aria-busy={search.isFetching}
        className="min-h-0 flex-1 overflow-auto p-1"
      >
        {query.text === "" && (
          <p className="p-2 text-xs text-muted">
            Finds text in every file of the project, including files that are
            not open.
          </p>
        )}
        <ul>
          {results?.files.map(({ path, matches }) => {
            const open = !collapsed.has(path);
            const folder = dirname(path);
            return (
              <li key={path} className="pb-1">
                <button
                  type="button"
                  title={path}
                  aria-expanded={open}
                  onClick={() => toggle(path)}
                  className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] hover:bg-fill focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {open ? (
                    <ChevronDown className="size-3.5 shrink-0 text-muted" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-muted" />
                  )}
                  <span className="shrink-0 font-medium">{basename(path)}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted">
                    {folder}
                  </span>
                  <span className="shrink-0 text-xs text-muted tabular-nums">
                    {matches.length}
                  </span>
                </button>
                {open && (
                  <ul>
                    {matches.map((match) => {
                      const key = `${path}:${match.line}:${match.column}`;
                      return (
                        <li key={key}>
                          <button
                            type="button"
                            data-match
                            title={`${path}:${match.line}`}
                            aria-current={opened === key || undefined}
                            onClick={() => {
                              setOpened(key);
                              onSelect(path, match);
                            }}
                            className="flex w-full min-w-0 gap-2 rounded-md py-1 pr-1.5 pl-2 text-left text-xs leading-snug text-muted hover:bg-fill focus-visible:bg-fill focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current]:bg-accent/12"
                          >
                            <span className="w-7 shrink-0 text-right text-[11px] leading-[1.5] tabular-nums opacity-80">
                              {match.line}
                            </span>
                            <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
                              {match.before}
                              <mark className="rounded-[3px] bg-accent/18 font-medium text-foreground">
                                {match.text}
                              </mark>
                              {match.after}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
