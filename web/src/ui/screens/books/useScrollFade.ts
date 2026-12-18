import { useCallback, useRef } from "react";

/**
 * For a sideways-scrolling row: sets `data-more` on the element while there is more to the right, so the CSS fade
 * shows only then (it lifts once the row is scrolled to its end, or when everything fits). Use as a ref callback.
 */
export function useScrollFade<T extends HTMLElement>(): (el: T | null) => void {
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback((el: T | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!el) return;
    const update = () => {
      const more = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      if (more) el.dataset.more = "";
      else delete el.dataset.more;
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    cleanup.current = () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, []);
}
