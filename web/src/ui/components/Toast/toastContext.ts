import { createContext, useContext } from "react";

export interface ToastOptions {
  message: string;
  /** ok = green tick (default); warn = peach alert. */
  tone?: "ok" | "warn";
  /** e.g. { label: "Undo", onAction: … } */
  action?: { label: string; onAction: () => void };
  /** Auto-dismiss after this many ms. Default 5000; 0 keeps it until dismissed. */
  duration?: number;
  /** Never pushed off by later toasts (only three unpinned ones stay on screen). Give it an action to dismiss it by. */
  pinned?: boolean;
}

export interface ToastApi {
  show: (options: ToastOptions) => void;
}

export const ToastContext = createContext<ToastApi | null>(null);

/** Show a toast. Must be inside <ToastProvider> (the app shell provides one). */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>");
  return api;
}

/** Marks the toast stack (data-toast-viewport), so an open sheet can let its actions be used without closing. */
export const TOAST_VIEWPORT_ATTR = "data-toast-viewport";
