import { describe, expect, it, vi } from "vitest";
import type { Heading } from "@/lib/api/types/Heading";
import {
  CursorPosition,
  headingAt,
  headingKey,
  nestHeadings,
  visibleItems,
} from "./outline";

const heading = (level: number, title: string, line = 1, file = "a.tex") =>
  ({ level, title, number: null, line, file }) satisfies Heading;

const DOCUMENT = [
  heading(1, "One", 1),
  heading(2, "One A", 5),
  heading(4, "Deep", 7),
  heading(2, "One B", 9),
  heading(1, "Two", 1, "b.tex"),
];

describe("nestHeadings", () => {
  it("indents by nesting, not by level", () => {
    expect(
      nestHeadings(DOCUMENT).map((i) => [i.title, i.depth, i.hasChildren]),
    ).toEqual([
      ["One", 0, true],
      ["One A", 1, true],
      ["Deep", 2, false],
      ["One B", 1, false],
      ["Two", 0, false],
    ]);
    // An article starts at \section.
    expect(nestHeadings([heading(2, "Only")])[0].depth).toBe(0);
    expect(nestHeadings([])).toEqual([]);
  });
});

describe("headingKey", () => {
  it("stays the same when a compilation renumbers the document", () => {
    const [one] = DOCUMENT;
    expect(headingKey({ ...one, number: "3" })).toBe(headingKey(one));
  });
});

describe("visibleItems", () => {
  it("hides what is inside a collapsed heading", () => {
    const items = nestHeadings(DOCUMENT);
    const titles = (collapsed: Heading[]) =>
      visibleItems(items, new Set(collapsed.map(headingKey))).map(
        (i) => i.title,
      );
    expect(titles([])).toHaveLength(5);
    expect(titles([DOCUMENT[0]])).toEqual(["One", "Two"]);
    expect(titles([DOCUMENT[1]])).toEqual(["One", "One A", "One B", "Two"]);
    expect(titles([DOCUMENT[0], DOCUMENT[1]])).toEqual(["One", "Two"]);
  });
});

describe("headingAt", () => {
  it("finds the heading the cursor is under", () => {
    expect(headingAt(DOCUMENT, "a.tex", 8)).toBe(2);
    expect(headingAt(DOCUMENT, "a.tex", 5)).toBe(1);
    expect(headingAt(DOCUMENT, "b.tex", 900)).toBe(4);
    expect(headingAt([heading(1, "Late", 5)], "a.tex", 4)).toBe(-1);
    expect(headingAt(DOCUMENT, "c.tex", 1)).toBe(-1);
    expect(headingAt(DOCUMENT, null, 1)).toBe(-1);
  });
});

describe("CursorPosition", () => {
  it("tells listeners only about real moves", () => {
    const cursor = new CursorPosition();
    const listener = vi.fn();
    const stop = cursor.subscribe(listener);
    cursor.set("a.tex", 3);
    cursor.set("a.tex", 3);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    cursor.set("a.tex", 4);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
