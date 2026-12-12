import { useEffect, useState } from "react";
import { useHref, useNavigate } from "react-router-dom";
import { Button, Sheet } from "../../components";
import { clearDraft } from "./draft";
import s from "./Settings.module.css";

/**
 * The in-app path a link goes to ("/deals" for the router's "#/deals"), or null for other pages, new tabs and
 * modified clicks. `root` is the router's own href for "/" ("#/" in the app).
 */
function appPath(e: MouseEvent, root: string): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = (e.target as Element | null)?.closest?.("a[href]");
  if (!(a instanceof HTMLAnchorElement) || (a.target && a.target !== "_self") || a.hasAttribute("download")) return null;
  const href = a.getAttribute("href") ?? "";
  return href.startsWith(root) ? `/${href.slice(root.length)}` : null;
}

/**
 * Following a link out of Settings with unsaved Stores or Region changes asks first (the router is a HashRouter, so
 * there's no navigation blocker; links are caught before the router sees them). /settings/lists counts as Settings.
 */
export function LeaveGuard({ dirty, changes }: { dirty: boolean; changes: string[] }) {
  const navigate = useNavigate();
  const root = useHref("/");
  const [to, setTo] = useState<string | null>(null);
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      const path = appPath(e, root);
      if (path === null || path === "/settings" || path.startsWith("/settings/") || path.startsWith("/settings?")) return;
      e.preventDefault();
      e.stopPropagation();
      setTo(path);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dirty, root]);
  const n = changes.length;
  return (
    <Sheet
      open={to !== null && dirty}
      onOpenChange={(o) => !o && setTo(null)}
      title="Leave without saving?"
      description={n === 1 ? "You have 1 unsaved change in Settings." : `You have ${n} unsaved changes in Settings.`}
      footer={
        <div className={s.sheetActions}>
          <Button variant="ghost" onClick={() => setTo(null)}>
            Keep editing
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              const path = to;
              setTo(null);
              clearDraft();
              if (path) navigate(path);
            }}
          >
            Discard and leave
          </Button>
        </div>
      }
    >
      <ul className={s.leaveList}>
        {changes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </Sheet>
  );
}
