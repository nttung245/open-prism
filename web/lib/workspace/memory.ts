/**
 * What a project looked like when it was last on screen: its tabs, the place in each file and
 * in the PDF. Kept per project in this browser, not in the project itself.
 */
import type { EditorState } from "@codemirror/state";

/** A 1-based line and column, which survive a change elsewhere in the file better than an offset. */
export type Place = { line: number; column: number };

export type SavedTab = {
  path: string;
  cursor: Place;
  /** The first text on screen; `null` shows the cursor instead. */
  top: Place | null;
};

export type PdfPlace = {
  /** The file the PDF was made from. */
  document: string;
  /** 1-based page at the top of the view, and how much of it is above the view (0 to 1). */
  page: number;
  ratio: number;
};

export type SavedWorkspace = {
  tabs: SavedTab[];
  active: string | null;
  pdf: PdfPlace | null;
};

const SAVE_DELAY_MS = 400;

const keyOf = (projectId: string) => `openprism:workspace:${projectId}`;

export function placeAt(state: EditorState, pos: number): Place {
  const line = state.doc.lineAt(Math.min(pos, state.doc.length));
  return { line: line.number, column: pos - line.from + 1 };
}

/** The nearest position the document still has. */
export function offsetOf(state: EditorState, { line, column }: Place): number {
  const target = state.doc.line(Math.min(Math.max(line, 1), state.doc.lines));
  return Math.min(target.from + Math.max(column - 1, 0), target.to);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parsePlace(value: unknown): Place | null {
  if (!isRecord(value)) return null;
  const { line, column } = value;
  return Number.isInteger(line) && Number.isInteger(column)
    ? { line: line as number, column: column as number }
    : null;
}

/** Reads what was stored, leaving out anything that is not as expected. */
export function parseWorkspace(text: string | null): SavedWorkspace | null {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "null");
  } catch {
    return null;
  }
  if (!isRecord(value) || !Array.isArray(value.tabs)) return null;
  const tabs = new Map<string, SavedTab>();
  for (const tab of value.tabs as unknown[]) {
    if (!isRecord(tab) || typeof tab.path !== "string") continue;
    tabs.set(tab.path, {
      path: tab.path,
      cursor: parsePlace(tab.cursor) ?? { line: 1, column: 1 },
      top: parsePlace(tab.top),
    });
  }
  const { active, pdf } = value;
  return {
    tabs: [...tabs.values()],
    active: typeof active === "string" ? active : null,
    pdf:
      isRecord(pdf) &&
      typeof pdf.document === "string" &&
      Number.isInteger(pdf.page) &&
      (pdf.page as number) >= 1 &&
      Number.isFinite(pdf.ratio)
        ? {
            document: pdf.document,
            page: pdf.page as number,
            ratio: pdf.ratio as number,
          }
        : null,
  };
}

/** The tabs whose files still exist, and which of them to show; `null` if there are none. */
export function tabsToRestore(
  saved: SavedWorkspace | null,
  files: ReadonlySet<string>,
): { tabs: SavedTab[]; active: string } | null {
  const tabs = saved?.tabs.filter((tab) => files.has(tab.path)) ?? [];
  const last = tabs.at(-1);
  if (!saved || !last) return null;
  const active = tabs.find((tab) => tab.path === saved.active) ?? last;
  return { tabs, active: active.path };
}

export function loadWorkspace(projectId: string): SavedWorkspace | null {
  try {
    return parseWorkspace(window.localStorage.getItem(keyOf(projectId)));
  } catch {
    // Storage may be unavailable; the project then opens at its main file.
    return null;
  }
}

/** For a project that was deleted. */
export function forgetWorkspace(projectId: string) {
  try {
    window.localStorage.removeItem(keyOf(projectId));
  } catch {
    // Nothing was stored either.
  }
}

/** Stores the workspace a moment after the last change, or at once when the page goes away. */
export class WorkspaceMemory {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly projectId: string,
    /** `null` while there is nothing worth keeping, such as before the tabs are back. */
    private readonly collect: () => SavedWorkspace | null,
  ) {}

  /** Something changed. */
  touch = () => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(this.save, SAVE_DELAY_MS);
  };

  /** Stores a change that is still waiting. */
  flush = () => {
    if (this.timer) this.save();
  };

  private save = () => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const workspace = this.collect();
    if (!workspace) return;
    try {
      window.localStorage.setItem(
        keyOf(this.projectId),
        JSON.stringify(workspace),
      );
    } catch {
      // Storage may be full or unavailable; the project then opens as it was before.
    }
  };
}
