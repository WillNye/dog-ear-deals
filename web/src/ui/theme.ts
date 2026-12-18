import { useCallback, useSyncExternalStore } from "react";

export type ThemePref = "system" | "light" | "dark";

export const THEME_KEY = "dogear.theme";
const EVENT = "dogear-theme-change";

export function readThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** Apply a preference to <html>. "system" removes the attribute so prefers-color-scheme decides (tokens.css). */
export function applyTheme(pref: ThemePref, root: HTMLElement = document.documentElement): void {
  if (pref === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", pref);
}

export function setThemePref(pref: ThemePref): void {
  try {
    if (pref === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, pref);
  } catch {
    // Storage may be unavailable (private mode); the choice still applies for this session.
  }
  applyTheme(pref);
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

/** The stored theme preference and a setter (system | light | dark). */
export function useThemePref(): [ThemePref, (pref: ThemePref) => void] {
  const pref = useSyncExternalStore(subscribe, readThemePref, () => "system" as ThemePref);
  return [pref, useCallback((p: ThemePref) => setThemePref(p), [])];
}
