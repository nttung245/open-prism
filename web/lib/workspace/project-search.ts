/** Finding text in every file of a project; the server searches, see `crates/core/src/search.rs`. */
import type { SearchResults } from "@/lib/api/types/SearchResults";

export type ProjectQuery = {
  text: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
};

export const EMPTY_QUERY: ProjectQuery = {
  text: "",
  caseSensitive: false,
  wholeWord: false,
  regexp: false,
};

export function searchUrl(
  projectId: string,
  query: ProjectQuery,
): `/api/${string}` {
  const params = new URLSearchParams({ q: query.text });
  for (const option of ["caseSensitive", "wholeWord", "regexp"] as const)
    if (query[option]) params.set(option, "true");
  return `/api/projects/${projectId}/search?${params}`;
}

/** Selected text worth searching for: some text within one line. */
export function searchableSelection(text: string | undefined): string | null {
  return text?.trim() && !/[\r\n]/.test(text) ? text : null;
}

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export function describeResults({ files, truncated }: SearchResults): string {
  const total = files.reduce((sum, file) => sum + file.matches.length, 0);
  if (total === 0) return "No results";
  if (truncated) return `First ${total} results`;
  return `${plural(total, "result")} in ${plural(files.length, "file")}`;
}
