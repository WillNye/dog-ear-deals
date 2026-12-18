/**
 * Errors the engine throws, read the contract's way. The engine's errors cross the worker boundary as a plain `Error`
 * named "EngineError" whose message starts with a code: "busy", "not_ready", "invalid_criteria: <detail>". The UI
 * reads the code and shows its own words for it. It never shows `message`: the detail is for logs, not readers.
 */

/** The codes the engine may throw (Plan 5 decision 3). Unknown codes are possible; treat them as "something failed". */
export type EngineErrorCode =
  | "not_ready" | "busy" | "invalid_criteria" | "not_found" | "unavailable" | "disabled" | "session_invalid"
  | "not_backup" | "newer_version" | "corrupt" | "interrupted" | "pipeline_error" | "key_destroy_failed" | "delete_failed"
  | "restore_failed" | "worker_failed" | "relay_unreachable" | "relay_refused" | "offline" | "verification_failed";

const CODED = /^([a-z][a-z0-9_]*)(?::\s*([\s\S]*))?$/;

/**
 * An error shaped like the engine's: name "EngineError", message "code" or "code: detail". The sample engine may use
 * a code of its own (an over-long list name), which the UI treats like any unknown code.
 */
export function engineError(code: EngineErrorCode | (string & {}), detail?: string): Error {
  const e = new Error(detail ? `${code}: ${detail}` : code);
  e.name = "EngineError";
  return e;
}

function messageOf(e: unknown): string | null {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  return null;
}

/** The engine's code for `e` ("invalid_criteria"), or null when `e` isn't an engine error. */
export function engineErrorCode(e: unknown): string | null {
  const m = messageOf(e)?.match(CODED);
  return m ? m[1] : null;
}

/** The detail after the code, for logs and tests only: never shown to readers. */
export function engineErrorDetail(e: unknown): string | null {
  const m = messageOf(e)?.match(CODED);
  return m?.[2] ? m[2] : null;
}
