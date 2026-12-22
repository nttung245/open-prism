/** Logic of the outline panel; no DOM, so it can be tested. */
import type { Heading } from "@/lib/api/types/Heading";

export type OutlineItem = Heading & {
  /** Position in the document; identifies the item until the outline changes. */
  index: number;
  /** Indentation: how many headings it is inside. */
  depth: number;
  hasChildren: boolean;
};

/** Nests headings by level. A skipped level (a subsection right in a chapter) adds one step. */
export function nestHeadings(headings: readonly Heading[]): OutlineItem[] {
  const parents: number[] = [];
  return headings.map((heading, index) => {
    while (parents.length > 0 && parents[parents.length - 1] >= heading.level)
      parents.pop();
    const depth = parents.length;
    parents.push(heading.level);
    const next = headings[index + 1];
    return {
      ...heading,
      index,
      depth,
      hasChildren: next !== undefined && next.level > heading.level,
    };
  });
}

/** Names a heading across outline updates, which move lines and positions. */
export function headingKey(heading: Heading): string {
  return `${heading.file}\n${heading.level}\n${heading.title}`;
}

/** The items to show when those in `collapsed` hide what is inside them. */
export function visibleItems(
  items: readonly OutlineItem[],
  collapsed: ReadonlySet<string>,
): OutlineItem[] {
  let hiddenBelow: number | null = null;
  return items.filter((item) => {
    if (hiddenBelow !== null && item.depth > hiddenBelow) return false;
    hiddenBelow =
      item.hasChildren && collapsed.has(headingKey(item)) ? item.depth : null;
    return true;
  });
}

/** Index of the last heading at or before a line of a file; -1 above its first heading. */
export function headingAt(
  headings: readonly Heading[],
  path: string | null,
  line: number,
): number {
  let found = -1;
  let foundLine = 0;
  headings.forEach((heading, index) => {
    if (
      heading.file === path &&
      heading.line <= line &&
      heading.line >= foundLine
    ) {
      found = index;
      foundLine = heading.line;
    }
  });
  return found;
}

/** Where the editor's cursor is. Outside React state, so moving it does not render the page. */
export class CursorPosition {
  private listeners = new Set<() => void>();
  path: string | null = null;
  line = 1;

  set(path: string, line: number) {
    if (path === this.path && line === this.line) return;
    this.path = path;
    this.line = line;
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}
