import { describe, expect, it } from "vitest";
import type { SearchMatch } from "@/lib/api/types/SearchMatch";
import {
  describeResults,
  EMPTY_QUERY,
  searchableSelection,
  searchUrl,
} from "./project-search";

const match: SearchMatch = {
  line: 1,
  column: 1,
  length: 1,
  before: "",
  text: "x",
  after: "",
};

describe("searchUrl", () => {
  it("encodes LaTeX and sends only the options that are on", () => {
    expect(searchUrl("p1", { ...EMPTY_QUERY, text: "\\ref{a&b} 50%+" })).toBe(
      "/api/projects/p1/search?q=%5Cref%7Ba%26b%7D+50%25%2B",
    );
    expect(
      searchUrl("p1", { ...EMPTY_QUERY, text: "é", wholeWord: true }),
    ).toBe("/api/projects/p1/search?q=%C3%A9&wholeWord=true");
  });
});

describe("searchableSelection", () => {
  it("takes text within one line, as selected", () => {
    expect(searchableSelection("mô hình ")).toBe("mô hình ");
    expect(searchableSelection("one\ntwo")).toBeNull();
    expect(searchableSelection("  ")).toBeNull();
    expect(searchableSelection(undefined)).toBeNull();
  });
});

describe("describeResults", () => {
  it("counts matches and files", () => {
    const files = (...counts: number[]) =>
      counts.map((count, i) => ({
        path: `${i}.tex`,
        matches: Array.from({ length: count }, () => match),
      }));
    const describeFiles = (truncated: boolean, ...counts: number[]) =>
      describeResults({ files: files(...counts), truncated });
    expect(describeFiles(false)).toBe("No results");
    expect(describeFiles(false, 1)).toBe("1 result in 1 file");
    expect(describeFiles(false, 2, 1)).toBe("3 results in 2 files");
    expect(describeFiles(true, 600, 400)).toBe("First 1000 results");
  });
});
