import { useSyncExternalStore } from "react";

/** The phone/desktop breakpoint, matching the CSS (`@media (min-width: 900px)`). */
export const DESKTOP_QUERY = "(min-width: 900px)";

function subscribe(query: string, onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mql = window.matchMedia(query);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/** Live media-query match. False where matchMedia is unavailable (jsdom), i.e. phone layout. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => subscribe(query, cb),
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

/** True at or above the 900px breakpoint. */
export function useIsDesktop(): boolean {
  return useMediaQuery(DESKTOP_QUERY);
}
