import { observationKey, PROVIDER_LABEL, PROVIDER_RETAILERS, RETAILER_LABEL } from "../../core";
import type { ObservationKey, OwnedBookInput, ProviderCode, RetailerBookKey, RetailerCode } from "../../core";
import type { OpName } from "../ops/catalog";
import { decodeIncremental, decodeLibraryItem, decodeLibraryState, decodeRemoved, type OutcomeReason } from "../ops/decode";
import { TOKEN_SAVE_FAILED } from "../ops/consume";
import { throwIfFatal, type OpOutcome, type RunOp } from "../ops/types";
import type { RunContext } from "./context";
import type { RunLedger } from "./ledger";

/** One library op of a check or sync. `planLibraries` (Task 15) builds these. */
export interface LibraryTask { provider: ProviderCode; op: OpName; retailers: RetailerCode[]; kind: "full" | "incremental"; args: Record<string, unknown> }

/** Why most of a retailer's skipped books were skipped (Plan 2 `skip` reasons); anything else reads as "other". */
export type SkipCause = Extract<OutcomeReason, "throttled" | "unavailable" | "rejected"> | "other";

const SKIPPED_TEXT: Readonly<Record<SkipCause, { all: string; some: string }>> = {
  throttled: { all: "was busy and skipped every book this time", some: "was busy, so some books weren't checked this time" },
  unavailable: { all: "couldn't be reached, so no books were checked this time", some: "couldn't be reached for some books this time" },
  rejected: { all: "turned down every search this time", some: "turned down some searches this time" },
  other: { all: "skipped every book this time", some: "skipped some books this time" },
};

/**
 * User-facing warning text for the phase steps (plan, Lane C). The UI shows these as written, so they stay plain
 * English with no internal words.
 */
export const WARNING_TEXT = {
  ownership_unknown: (r: RetailerCode) => `Ownership from ${RETAILER_LABEL[r]} unknown; deals may include books you own there`,
  /** Chirp tracked without a sign-in: ownership is unknown because there is no sign-in to read the library with. */
  chirp_anonymous: () => "Ownership from Chirp unknown; deals may include books you own there",
  library_stored_copy: (r: RetailerCode) => `Couldn't refresh your ${RETAILER_LABEL[r]} library, so the last saved copy was used`,
  wishlist_failed: (r: RetailerCode) => `Couldn't refresh your ${RETAILER_LABEL[r]} wishlist, so the last saved copy was used`,
  auth_expired: (p: ProviderCode) => `Your ${PROVIDER_LABEL[p]} sign-in expired. Reconnect it in Settings`,
  malformed_item: (r: RetailerCode) => `Some ${RETAILER_LABEL[r]} results couldn't be read and were skipped`,
  price_failed: (r: RetailerCode) => `Some ${RETAILER_LABEL[r]} prices couldn't be checked`,
  kindle_throttled: (n: number) => `Kindle was busy; ${n} ${n === 1 ? "book" : "books"} not checked`,
  match_failed: (r: RetailerCode) => `Some ${RETAILER_LABEL[r]} books couldn't be matched; they'll be tried next check`,
  chirp_signin_expired: () => "Chirp sign-in expired. Prices are still checked; reconnect to hide books you already own.",
  /** Books a retailer answered with `skip` (not `no_offer`), by the most common reason. */
  price_skipped: (r: RetailerCode, cause: SkipCause, all: boolean) =>
    `${RETAILER_LABEL[r]} ${all ? SKIPPED_TEXT[cause].all : SKIPPED_TEXT[cause].some}`,
  list_price_failed: () => "Chirp couldn't be reached, so some Libro.fm list prices will be looked up next check",
  /** Run-level: the kill switch stopped the job (`disabled`). The UI's paused screens key on this code. */
  paused: () => "Checks are paused for now. Your list is saved.",
  /** A store's renewed sign-in couldn't be saved on this device (TOKEN_SAVE_FAILED). */
  token_save_failed: (p: ProviderCode) =>
    `We couldn't save your renewed ${PROVIDER_LABEL[p]} sign-in on this device. If ${PROVIDER_LABEL[p]} stops working, reconnect it.`,
  /** Run-level: the relay couldn't be reached at all (`relay_unreachable` or `offline`), so the job stopped. */
  network: () => "We couldn't reach the stores. Check your connection, then try again.",
  /** Run-level: the relay answered but turned the requests away (`relay_refused`: its monthly budget, or too many requests). */
  relay_refused: () =>
    "The relay is turning requests away right now, usually because it reached its monthly budget or saw too many requests in a short time. Try again later.",
  /** Run-level: Turnstile failed twice in the job (`verification_failed`: a blocked script, a dismissed challenge). */
  verification_failed: () =>
    "The quick browser check didn't finish, so no store was checked. Try again, and if a content blocker is on, let the check through.",
  /** Stands in for an op's own warning line, whose text the engine doesn't write. */
  op_warning: (r: RetailerCode) => `Some ${RETAILER_LABEL[r]} results may be incomplete this time`,
} as const;

/** Runs every promise to the end, then rethrows the first rejection, so no step keeps writing after the job fails. */
export async function settleAll(ps: readonly Promise<unknown>[]): Promise<void> {
  const results = await Promise.allSettled(ps);
  for (const r of results) if (r.status === "rejected") throw r.reason;
}

const isProvider = (s: string): s is ProviderCode => Object.hasOwn(PROVIDER_RETAILERS, s);

/**
 * Takes each op's TOKEN_SAVE_FAILED warnings out of its outcome and records one run warning per provider (under its
 * first retailer), so a sign-in update that couldn't be saved never fails the check and is never forwarded as an
 * ordinary op warning.
 */
export function tokenSaveWarnings(inner: RunOp, ledger: RunLedger): RunOp {
  return async (call, h) => {
    const out = await inner(call, h);
    if (!out.warnings.some((w) => w.code === TOKEN_SAVE_FAILED)) return out;
    for (const w of out.warnings) {
      const p = w.message;
      if (w.code === TOKEN_SAVE_FAILED && isProvider(p)) ledger.warn(TOKEN_SAVE_FAILED, WARNING_TEXT.token_save_failed(p), PROVIDER_RETAILERS[p][0]);
    }
    return { ...out, warnings: out.warnings.filter((w) => w.code !== TOKEN_SAVE_FAILED) };
  };
}

/**
 * Forwards an op's warning lines to the ledger, under `retailer`. The code is kept; the message is the engine's own
 * plain text, because the UI shows it as written and the op's text isn't ours to vouch for.
 */
export function forwardWarnings(ctx: RunContext, o: OpOutcome, retailer: RetailerCode): void {
  for (const w of o.warnings) ctx.ledger.warn(w.code, WARNING_TEXT.op_warning(retailer), retailer);
}

/** Warns `auth_expired` for `provider` under `retailer`, at most once per provider per run. */
export function warnAuthExpired(ctx: RunContext, provider: ProviderCode, retailer: RetailerCode): void {
  const siblings = PROVIDER_RETAILERS[provider];
  const warned = ctx.ledger.summary({ durationMs: 0, tbrCount: 0, dealsFound: 0 }).warnings
    .some((w) => w.code === "auth_expired" && w.retailer !== null && siblings.includes(w.retailer));
  if (!warned) ctx.ledger.warn("auth_expired", WARNING_TEXT.auth_expired(provider), retailer);
}

/**
 * Runs in which Kindle's pacing gave up while matching. Prices then sends the run's one `kindle_throttled` warning,
 * counting both the unmatched books and any it couldn't price, so the warning never carries the smaller count.
 */
const kindleGaveUpRuns = new WeakSet<RunLedger>();
export function markKindleGaveUp(ctx: RunContext): void {
  kindleGaveUpRuns.add(ctx.ledger);
}
export function kindleGaveUp(ctx: RunContext): boolean {
  return kindleGaveUpRuns.has(ctx.ledger);
}

/**
 * An `auth_expired` outcome for `provider`. Returns whether the retailers are now failed for the run.
 * - Chirp (ruling): its prices need no sign-in, so it isn't failed. The connection is marked expired, so later Chirp
 *   calls go anonymous, and `chirp_signin_expired` is warned once.
 * - Others: each retailer is failed and its progress set to `failed`. `auth_expired` is warned at most once per
 *   provider per run, under the first retailer given.
 */
export function handleAuthExpired(ctx: RunContext, provider: ProviderCode, retailers: readonly RetailerCode[]): boolean {
  if (provider === "chirp") {
    ctx.db.connections.setState("chirp", "expired");
    ctx.ledger.warn("chirp_signin_expired", WARNING_TEXT.chirp_signin_expired(), "chirp");
    return false;
  }
  const message = WARNING_TEXT.auth_expired(provider);
  for (const r of retailers) {
    ctx.ledger.fail(r, { code: "auth_expired", message });
    ctx.progress.retailer(r, { phase: "failed" });
  }
  if (retailers.length > 0) warnAuthExpired(ctx, provider, retailers[0]);
  return true;
}

/** Spec §9 step 1: every task concurrently. A failed task writes nothing, so a partial library never counts. */
export async function runLibraries(ctx: RunContext, tasks: readonly LibraryTask[]): Promise<void> {
  await settleAll(tasks.map((t) => runTask(ctx, t)));
}

async function runTask(ctx: RunContext, task: LibraryTask): Promise<void> {
  const items = new Map<ObservationKey, OwnedBookInput>();
  /** Removed books (done.state.removed) of every call of the op: each continuation's, then the final one's. */
  const removed = new Map<ObservationKey, RetailerBookKey>();
  const addRemoved = (state: Record<string, unknown> | null | undefined) => {
    for (const k of decodeRemoved(state)) if (task.retailers.includes(k.retailer)) removed.set(observationKey(k), k);
  };
  let malformed = 0;
  let total: number | null = null;
  const report = () => {
    for (const r of task.retailers) ctx.progress.retailer(r, { phase: "library", done: items.size, total });
  };
  report();

  const outcome = await ctx.runOp({ op: task.op, retailer: task.retailers[0], args: task.args, signal: ctx.signal }, {
    item(data) {
      const item = decodeLibraryItem(data);
      if (!item) {
        malformed += 1;
        return;
      }
      if (!task.retailers.includes(item.retailer)) return;
      items.set(observationKey(item), item);
      report();
    },
    progress(_done, t) {
      total = t;
      report();
    },
    continuation: addRemoved,
  });
  throwIfFatal(outcome);
  const first = task.retailers[0];
  if (malformed > 0) ctx.ledger.warn("malformed_item", WARNING_TEXT.malformed_item(first), first);
  forwardWarnings(ctx, outcome, first);

  if (!outcome.ok) {
    // A cancelled check isn't a failed refresh; the job's cancel path reports it.
    if (outcome.code === "aborted") return;
    const now = ctx.now();
    ctx.db.tx(() => {
      for (const r of task.retailers) {
        ctx.db.owned.recordSync({ retailer: r, at: now, ok: false, kind: task.kind, count: null, details: outcome.code });
      }
    });
    for (const r of task.retailers) {
      ctx.ledger.partial(r);
      if (ctx.db.owned.hasStoredCopy(r)) {
        ctx.ledger.warn("library_stored_copy", WARNING_TEXT.library_stored_copy(r), r);
        ctx.ledger.retailer(r).library = { count: 0, source: "stored_copy" };
      } else {
        ctx.ledger.warn("ownership_unknown", WARNING_TEXT.ownership_unknown(r), r);
        ctx.ledger.retailer(r).library = { count: 0, source: "none" };
      }
    }
    if (outcome.code === "auth_expired") handleAuthExpired(ctx, task.provider, task.retailers);
    return;
  }

  // An incremental request the proxy answered with the whole library is recorded as the full sync it was.
  const kind = task.kind === "incremental" && decodeIncremental(outcome.state) === false ? "full" : task.kind;
  // Removed books come only in done.state, and each call lists only its own (contract §4.1): the union of every
  // continuation's and the final call's.
  addRemoved(outcome.state);
  const now = ctx.now();
  const counts = new Map<RetailerCode, number>();
  ctx.db.tx(() => {
    for (const r of task.retailers) {
      const mine = [...items.values()].filter((b) => b.retailer === r);
      const gone = [...removed.values()].filter((b) => b.retailer === r);
      ctx.db.owned.upsert(r, mine, { kind, now, removed: gone });
      ctx.db.owned.recordSync({ retailer: r, at: now, ok: true, kind, count: mine.length, details: null });
      counts.set(r, mine.length);
    }
    const markers = decodeLibraryState(task.op, outcome.state);
    if (Object.keys(markers).length > 0) ctx.db.connections.setMarkers(task.provider, markers);
  });
  for (const r of task.retailers) ctx.ledger.retailer(r).library = { count: counts.get(r) ?? 0, source: kind };
}
