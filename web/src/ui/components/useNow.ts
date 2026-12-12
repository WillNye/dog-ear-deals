import { useEffect, useRef, useState } from "react";

/**
 * The current time, refreshed every `everyMs` while mounted and `active` ("2 h ago", countdowns). Keeps Date.now()
 * out of render. When it becomes active again (or the interval changes) it catches up at once, not at the next tick.
 */
export function useNow(everyMs = 1000, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  const mounting = useRef(true);
  useEffect(() => {
    // The first value is fresh from the initial render; later (re)starts may follow a long inactive spell.
    const catchUp = !mounting.current;
    mounting.current = false;
    if (!active) return;
    const tick = () => setNow(Date.now());
    const first = catchUp ? setTimeout(tick, 0) : null;
    const id = setInterval(tick, everyMs);
    return () => {
      if (first !== null) clearTimeout(first);
      clearInterval(id);
    };
  }, [everyMs, active]);
  return now;
}
