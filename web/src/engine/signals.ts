/**
 * A signal that aborts when any of `signals` does, with that signal's reason: `AbortSignal.any` where the browser has
 * it, else the same by hand. `AbortSignal.any` needs Safari 17.4, and iOS 17.0+ is a target (spec §6.1).
 *
 * The fallback listens once on each input, and lets go of every listener as soon as one fires. An input already
 * aborted gives an aborted signal at once.
 */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any([...signals]);
  const controller = new AbortController();
  const already = signals.find((s) => s.aborted);
  if (already) {
    controller.abort(already.reason);
    return controller.signal;
  }
  const listeners = signals.map((s) => {
    const onAbort = (): void => {
      for (const [signal, listener] of listeners) signal.removeEventListener("abort", listener);
      controller.abort(s.reason);
    };
    return [s, onAbort] as const;
  });
  for (const [signal, listener] of listeners) signal.addEventListener("abort", listener, { once: true });
  return controller.signal;
}
