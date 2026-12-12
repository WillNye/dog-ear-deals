import { useEffect, useState } from "react";

/**
 * Workaround for the route sheet (shell/BookSheet): it opens without a Radix Dialog.Trigger, and Radix's close
 * handler focuses the trigger, which is null, so focus falls to <body>. This remembers what had focus when the sheet
 * opened (read during the first render, before Radix moves focus into the dialog) and puts focus back there after
 * the sheet unmounts, unless something else has taken focus by then.
 */
export function useReturnFocus(enabled: boolean): void {
  const [opener] = useState<Element | null>(() => (enabled && typeof document !== "undefined" ? document.activeElement : null));
  useEffect(() => {
    if (!enabled || !(opener instanceof HTMLElement) || opener === document.body) return;
    return () => {
      // Radix restores (to nothing) in a timeout of its own; run after it.
      setTimeout(() => {
        setTimeout(() => {
          const active = document.activeElement;
          if (opener.isConnected && (active === null || active === document.body)) opener.focus();
        }, 0);
      }, 0);
    };
  }, [enabled, opener]);
}
