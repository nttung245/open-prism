/**
 * Appearance preferences: light or dark (or follow the system), the accent colour, and the
 * background tint. They are kept per browser in `localStorage` and applied as `data-*`
 * attributes on `<html>`, which `globals.css` turns into colours.
 */

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const ACCENTS = [
  "blue",
  "purple",
  "pink",
  "orange",
  "yellow",
  "green",
  "teal",
  "graphite",
] as const;
export type Accent = (typeof ACCENTS)[number];

export const BACKGROUNDS = ["neutral", "accent", "warm", "cool"] as const;
export type Background = (typeof BACKGROUNDS)[number];

export type Appearance = {
  theme: Theme;
  accent: Accent;
  background: Background;
};

export const DEFAULT_APPEARANCE: Appearance = {
  theme: "system",
  accent: "blue",
  background: "neutral",
};

export const APPEARANCE_KEY = "openprism:appearance";

const pick = <T extends string>(
  allowed: readonly T[],
  value: unknown,
  fallback: T,
): T =>
  typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;

/** Reads stored preferences; anything missing or unknown falls back to the default. */
export function parseAppearance(raw: string | null): Appearance {
  let value: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object")
      value = parsed as Record<string, unknown>;
  } catch {
    // A damaged value is replaced by the defaults.
  }
  return {
    theme: pick(THEMES, value.theme, DEFAULT_APPEARANCE.theme),
    accent: pick(ACCENTS, value.accent, DEFAULT_APPEARANCE.accent),
    background: pick(
      BACKGROUNDS,
      value.background,
      DEFAULT_APPEARANCE.background,
    ),
  };
}

/** Light or dark, once "system" is decided by the operating system's setting. */
export function resolveTheme(theme: Theme, systemDark: boolean) {
  if (theme === "system") return systemDark ? "dark" : "light";
  return theme;
}

const systemDark = () =>
  window.matchMedia("(prefers-color-scheme: dark)").matches;

export function applyAppearance(appearance: Appearance) {
  const root = document.documentElement;
  const resolved = resolveTheme(appearance.theme, systemDark());
  root.dataset.theme = resolved;
  root.dataset.accent = appearance.accent;
  root.dataset.background = appearance.background;
  root.style.colorScheme = resolved;
}

export function readAppearance(): Appearance {
  try {
    return parseAppearance(window.localStorage.getItem(APPEARANCE_KEY));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

const listeners = new Set<() => void>();

export function saveAppearance(appearance: Appearance) {
  try {
    window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance));
  } catch {
    // Without storage the choice lasts until the page is reloaded.
  }
  applyAppearance(appearance);
  for (const listener of listeners) listener();
}

/**
 * For `useSyncExternalStore`: changes made here, in another tab, or (for "system") in the
 * operating system's light or dark setting.
 */
export function subscribeAppearance(onChange: () => void) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onSystem = () => {
    const current = readAppearance();
    if (current.theme === "system") applyAppearance(current);
    onChange();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== APPEARANCE_KEY) return;
    applyAppearance(readAppearance());
    onChange();
  };
  listeners.add(onChange);
  media.addEventListener("change", onSystem);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    media.removeEventListener("change", onSystem);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Runs in `<head>` before the first paint so a dark page never flashes white. It repeats
 * `parseAppearance` and `applyAppearance` in plain ES5, without imports.
 */
export const APPEARANCE_SCRIPT = `(function(){try{var d=${JSON.stringify(DEFAULT_APPEARANCE)},v={};try{v=JSON.parse(localStorage.getItem(${JSON.stringify(APPEARANCE_KEY)})||"{}")||{}}catch(e){}var o={theme:${JSON.stringify(THEMES)},accent:${JSON.stringify(ACCENTS)},background:${JSON.stringify(BACKGROUNDS)}},a={};for(var k in o){a[k]=o[k].indexOf(v[k])>=0?v[k]:d[k]}var t=a.theme==="system"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):a.theme,r=document.documentElement;r.setAttribute("data-theme",t);r.setAttribute("data-accent",a.accent);r.setAttribute("data-background",a.background);r.style.colorScheme=t}catch(e){}})()`;
