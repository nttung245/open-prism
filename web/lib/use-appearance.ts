"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  APPEARANCE_KEY,
  type Appearance,
  parseAppearance,
  readAppearance,
  saveAppearance,
  subscribeAppearance,
} from "./appearance";

function storedAppearance(): string | null {
  try {
    return window.localStorage.getItem(APPEARANCE_KEY);
  } catch {
    return null;
  }
}

/** The appearance preferences and a function that changes some of them. */
export function useAppearance(): [
  Appearance,
  (change: Partial<Appearance>) => void,
] {
  // The stored string, not the parsed object: a snapshot must stay equal while nothing changes.
  const raw = useSyncExternalStore(
    subscribeAppearance,
    storedAppearance,
    () => null,
  );
  const appearance = useMemo(() => parseAppearance(raw), [raw]);
  const change = useCallback((next: Partial<Appearance>) => {
    saveAppearance({ ...readAppearance(), ...next });
  }, []);
  return [appearance, change];
}
