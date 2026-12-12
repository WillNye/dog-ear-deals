/**
 * Deals screen helpers: deal ids and run matching. Prices (with the discount rule) and dates are the shared ones
 * (ui/components/price.ts and time.ts).
 */
import type { BookKey, ConcreteFormat, Offer } from "../../../engine/api";
import { decodeBookKey, encodeBookKey } from "../../components";

/** True when one of these offers was found by that run (the contract's Latest: non-heartbeat rows with its id). */
export function foundInRun(offers: readonly Offer[], runId: number | null): boolean {
  return runId !== null && offers.some((o) => !o.observation.isHeartbeat && o.observation.runId === runId);
}

// ---- deal ids ------------------------------------------------------------------------------------------------------

export interface DealRef extends BookKey {
  format: ConcreteFormat;
}

/** One deal card's identity (book and format): "<book key>.<format>". Also the `deal` URL param. */
export function dealId(d: DealRef): string {
  return `${encodeBookKey(d)}.${d.format}`;
}

export function parseDealId(s: string | null): DealRef | null {
  if (!s) return null;
  const dot = s.lastIndexOf(".");
  const format = s.slice(dot + 1);
  if (dot < 1 || (format !== "audiobook" && format !== "ebook")) return null;
  const key = decodeBookKey(s.slice(0, dot));
  return key ? { ...key, format } : null;
}
