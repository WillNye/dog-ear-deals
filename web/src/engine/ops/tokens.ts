import type { Database } from "../../db";
import type { TokensLine } from "../../schema/generated";

/** Merges a `tokens` stream line into the provider's stored bundle. Kobo rotates its refresh token on every refresh,
 *  so callers await this before reading the next line. Never logs the tokens. */
export function persistTokensLine(db: Database, line: TokensLine): Promise<void> {
  return db.connections.mergeTokens(line.provider, line.tokens);
}
