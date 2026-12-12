/* eslint-disable @typescript-eslint/no-unused-vars -- contract stubs; parameters are used by the real implementations */
import type { Database } from "./api";

export type * from "./api";

// TODO(Plan 4): the real implementation, plus `TokenVault` from ./vault.
export function openDatabase(_opts: { driver: "opfs" | "memory"; vault: unknown; now?: () => number }): Promise<Database> {
  throw new Error("not implemented (Plan 4)");
}
