import { Check, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "../cx";
import styles from "./Toast.module.css";
import { ToastContext, type ToastOptions } from "./toastContext";

interface Item extends ToastOptions {
  id: number;
}

/** The ink toast: a tick, a message, an optional action (e.g. Undo). */
export function Toast({ message, tone = "ok", action, onDismiss }: ToastOptions & { onDismiss?: () => void }) {
  return (
    <div className={cx(styles.toast, tone === "warn" && styles.warn)}>
      {tone === "warn" ? <TriangleAlert aria-hidden="true" /> : <Check aria-hidden="true" />}
      <span className={styles.message}>{message}</span>
      {action && (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            action.onAction();
            onDismiss?.();
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/** Provides useToast() and renders the toast stack in a polite live region. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setItems((list) => list.filter((t) => t.id !== id));
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
  }, []);

  const show = useCallback(
    (options: ToastOptions) => {
      const id = nextId.current++;
      // Newest last; keep at most three unpinned on screen. A pinned one stays until it is dismissed.
      setItems((list) => {
        const unpinned = list.filter((t) => !t.pinned);
        const evicted = new Set(unpinned.slice(0, Math.max(0, unpinned.length - 2)).map((t) => t.id));
        return [...list.filter((t) => !evicted.has(t.id)), { ...options, id }];
      });
      const duration = options.duration ?? 5000;
      if (duration > 0) timers.current.set(id, setTimeout(() => dismiss(id), duration));
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => clearTimeout(t));
  }, []);

  const api = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className={styles.viewport} role="status" aria-live="polite" data-toast-viewport="">
        {items.map((t) => (
          <Toast key={t.id} {...t} onDismiss={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}
