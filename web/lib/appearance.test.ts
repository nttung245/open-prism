import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  APPEARANCE_KEY,
  APPEARANCE_SCRIPT,
  DEFAULT_APPEARANCE,
  parseAppearance,
  resolveTheme,
} from "./appearance";

describe("parseAppearance", () => {
  it("reads a stored choice", () => {
    expect(
      parseAppearance(
        JSON.stringify({ theme: "dark", accent: "teal", background: "warm" }),
      ),
    ).toEqual({ theme: "dark", accent: "teal", background: "warm" });
  });

  it("falls back to the defaults when nothing is stored", () => {
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance("")).toEqual(DEFAULT_APPEARANCE);
  });

  it("replaces a damaged value with the defaults", () => {
    expect(parseAppearance("{not json")).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance('"dark"')).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance("null")).toEqual(DEFAULT_APPEARANCE);
  });

  it("keeps each valid field and drops only the unknown ones", () => {
    expect(
      parseAppearance(
        JSON.stringify({ theme: "light", accent: "red", background: 3 }),
      ),
    ).toEqual({ theme: "light", accent: "blue", background: "neutral" });
  });
});

describe("resolveTheme", () => {
  it("follows the system only for the system theme", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

/** Runs the `<head>` script against a fake page and returns what it set on `<html>`. */
function runScript(stored: string | null, systemDark: boolean) {
  const attributes: Record<string, string> = {};
  const style: { colorScheme?: string } = {};
  runInNewContext(APPEARANCE_SCRIPT, {
    localStorage: {
      getItem: (key: string) => (key === APPEARANCE_KEY ? stored : null),
    },
    matchMedia: () => ({ matches: systemDark }),
    document: {
      documentElement: {
        setAttribute: (name: string, value: string) => {
          attributes[name] = value;
        },
        style,
      },
    },
  });
  return { attributes, colorScheme: style.colorScheme };
}

describe("APPEARANCE_SCRIPT", () => {
  it("applies the stored choice before the first paint", () => {
    expect(
      runScript(
        JSON.stringify({ theme: "dark", accent: "pink", background: "cool" }),
        false,
      ),
    ).toEqual({
      attributes: {
        "data-theme": "dark",
        "data-accent": "pink",
        "data-background": "cool",
      },
      colorScheme: "dark",
    });
  });

  it("agrees with parseAppearance on missing, damaged and unknown values", () => {
    for (const stored of [
      null,
      "{not json",
      "null",
      JSON.stringify({ theme: "sepia", accent: "green", background: "warm" }),
    ]) {
      const expected = parseAppearance(stored);
      for (const systemDark of [false, true]) {
        const theme = resolveTheme(expected.theme, systemDark);
        expect(runScript(stored, systemDark)).toEqual({
          attributes: {
            "data-theme": theme,
            "data-accent": expected.accent,
            "data-background": expected.background,
          },
          colorScheme: theme,
        });
      }
    }
  });
});
