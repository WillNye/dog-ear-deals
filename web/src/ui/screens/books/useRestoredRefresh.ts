import { useEffect, useState } from "react";
import { useAppNavigationType } from "../../components";

/** Lists shown in this session: only these can have rows kept for the way back. */
const shown = new Set<string>();

/**
 * On Back to a phone list, BookCollection restores the rows it had when you left. A sync or a settings change may
 * have happened since (on another screen, with no event here), so this goes up by one when a list shown earlier in
 * the session comes back from history. Add it to the list's revision: the restored rows refresh in place, with the
 * scroll position kept. A first visit (even a reload, which is also a POP) fetches fresh anyway and gets no bump.
 */
export function useRestoredRefresh(enabled: boolean, listKey: string): number {
  const navType = useAppNavigationType();
  const [bump, setBump] = useState(0);
  const restoring = enabled && navType === "POP";
  useEffect(() => {
    const seen = shown.has(listKey);
    shown.add(listKey);
    if (!restoring || !seen) return;
    // After the restored rows are on screen and their scroll position applied.
    const id = requestAnimationFrame(() => setBump((n) => n + 1));
    return () => cancelAnimationFrame(id);
  }, [restoring, listKey]);
  return bump;
}
