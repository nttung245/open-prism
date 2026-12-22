import { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetWorkspace,
  loadWorkspace,
  offsetOf,
  parseWorkspace,
  placeAt,
  type SavedWorkspace,
  tabsToRestore,
  WorkspaceMemory,
} from "./memory";

const start = { line: 1, column: 1 };
const saved: SavedWorkspace = {
  tabs: [
    { path: "main.tex", cursor: start, top: null },
    {
      path: "ch/one.tex",
      cursor: { line: 40, column: 7 },
      top: { line: 31, column: 1 },
    },
  ],
  active: "ch/one.tex",
  pdf: { document: "main.tex", page: 12, ratio: 0.25 },
};

describe("places", () => {
  it("name a position by line and column, and find it again", () => {
    const state = EditorState.create({ doc: "một\nhai ba\n" });
    for (const pos of [0, 3, 4, 8, 11])
      expect(offsetOf(state, placeAt(state, pos))).toBe(pos);
    expect(placeAt(state, 8)).toEqual({ line: 2, column: 5 });
  });

  it("stay inside a document that became shorter", () => {
    const state = EditorState.create({ doc: "ab\ncd" });
    expect(offsetOf(state, { line: 90, column: 90 })).toBe(5);
    expect(offsetOf(state, { line: 1, column: 90 })).toBe(2);
    expect(offsetOf(state, { line: 0, column: -4 })).toBe(0);
  });
});

describe("parseWorkspace", () => {
  it("reads back what was stored", () => {
    expect(parseWorkspace(JSON.stringify(saved))).toEqual(saved);
  });

  it("leaves out what it does not understand", () => {
    for (const text of [null, "", "{", "3", "null", "{}", '{"tabs":1}'])
      expect(parseWorkspace(text)).toBeNull();
    expect(
      parseWorkspace(
        JSON.stringify({
          tabs: [
            1,
            { path: 2 },
            { path: "a.tex", cursor: { line: "1" }, top: 5 },
            { path: "a.tex" },
          ],
          active: 7,
          pdf: { document: "main.tex", page: 0, ratio: 0 },
        }),
      ),
    ).toEqual({
      tabs: [{ path: "a.tex", cursor: start, top: null }],
      active: null,
      pdf: null,
    });
  });
});

describe("tabsToRestore", () => {
  const paths = (files: string[], from: SavedWorkspace | null = saved) => {
    const found = tabsToRestore(from, new Set(files));
    return found && [found.tabs.map((tab) => tab.path), found.active];
  };

  it("keeps the order and the tab that was shown", () => {
    expect(paths(["ch/one.tex", "main.tex", "new.tex"])).toEqual([
      ["main.tex", "ch/one.tex"],
      "ch/one.tex",
    ]);
  });

  it("does without files that are gone", () => {
    expect(paths(["main.tex"])).toEqual([["main.tex"], "main.tex"]);
    expect(paths(["new.tex"])).toBeNull();
    expect(paths(["main.tex"], { ...saved, tabs: [] })).toBeNull();
    expect(paths(["main.tex"], null)).toBeNull();
  });
});

describe("WorkspaceMemory", () => {
  const storage = new Map<string, string>();
  beforeEach(() => {
    vi.useFakeTimers();
    storage.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stores once after a burst of changes, for its own project", () => {
    const collect = vi.fn(() => saved);
    const memory = new WorkspaceMemory("p1", collect);
    for (let i = 0; i < 5; i++) {
      memory.touch();
      vi.advanceTimersByTime(100);
    }
    expect(collect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(loadWorkspace("p1")).toEqual(saved);
    expect(loadWorkspace("p2")).toBeNull();
    forgetWorkspace("p1");
    expect(loadWorkspace("p1")).toBeNull();
  });

  it("stores a waiting change at once when the page goes away", () => {
    let workspace: SavedWorkspace | null = null;
    const memory = new WorkspaceMemory("p1", () => workspace);
    memory.flush();
    memory.touch();
    memory.flush();
    expect(storage.size).toBe(0);

    workspace = saved;
    memory.touch();
    memory.flush();
    expect(loadWorkspace("p1")).toEqual(saved);
    storage.clear();
    vi.advanceTimersByTime(1000);
    expect(storage.size).toBe(0);
  });
});
