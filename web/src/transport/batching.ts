import type { OpRequest } from "../schema/generated";

/** The proxy's request body limit (`MAX_BODY_BYTES` in proxy/dogear_proxy/app.py): UTF-8 bytes on the wire. */
export const MAX_REQUEST_BYTES = 65_536;
/** Kept free in a fresh batch for what a continuation adds to the same request: a batch cursor, refreshed tokens. */
export const CONTINUATION_HEADROOM_BYTES = 1_024;

const encoder = new TextEncoder();

/** The UTF-8 size of a request body as the transport sends it. (`string.length` counts UTF-16 code units: a CJK
 * title takes 3 bytes per character on the wire, an emoji 4.) */
export function requestBytes(body: OpRequest | string): number {
  return encoder.encode(typeof body === "string" ? body : JSON.stringify(body)).byteLength;
}

/**
 * Splits `units` (books, ASINs, ISBNs), in order, into batches of at most `maxCount` whose request, as `build`
 * makes it, stays within `maxBytes` UTF-8 bytes (default: the proxy's limit less the continuation headroom). The
 * count limit alone fits plain ASCII batches; long accented or CJK titles need the byte bound, or the whole batch is a
 * 413. A unit too large even alone gets a batch of its own (the transport then refuses it as `bad_request`).
 */
export function fitBatches<T>(
  units: readonly T[],
  maxCount: number,
  build: (batch: T[]) => OpRequest,
  maxBytes: number = MAX_REQUEST_BYTES - CONTINUATION_HEADROOM_BYTES,
): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  for (const unit of units) {
    const candidate = [...current, unit];
    if (current.length > 0 && (candidate.length > maxCount || requestBytes(build(candidate)) > maxBytes)) {
      batches.push(current);
      current = [unit];
    } else {
      current = candidate;
    }
    if (current.length === 1 && requestBytes(build(current)) > maxBytes) {
      batches.push(current);
      current = [];
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
