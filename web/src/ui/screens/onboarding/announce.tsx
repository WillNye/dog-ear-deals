import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

const AnnounceContext = createContext<((text: string) => void) | null>(null);

/**
 * One polite live region that outlives the screens inside it, so a change of screen (the check running, the first
 * deal, an ending) is read out. A region that mounts with the new screen is often not announced.
 */
export function Announcer({ children }: { children: ReactNode }) {
  const [text, setText] = useState("");
  return (
    <AnnounceContext.Provider value={setText}>
      {children}
      <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {text}
      </p>
    </AnnounceContext.Provider>
  );
}

/** Reads `text` out when it changes (empty text says nothing). No-op outside an <Announcer>. */
export function useAnnounce(text: string) {
  const set = useContext(AnnounceContext);
  useEffect(() => {
    if (set && text) set(text);
  }, [set, text]);
}
