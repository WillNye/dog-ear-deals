import type { Database } from "./api";
import type { SqlDb } from "./driver";
import type { TokenVault } from "./vault";

/** What every repository, view, maintenance and backup factory shares. */
export interface DbContext {
  readonly sql: SqlDb;
  readonly vault: TokenVault;
  now(): number;
  /** The data epoch (see epoch.ts). Only replaceAllData moves it on. */
  epoch: number;
  /** The assembled facade. Read it lazily inside methods, never at factory time. */
  readonly db: Database;
}
