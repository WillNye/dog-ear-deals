/**
 * Lab state in localStorage. TEMPORARY and gate-only: tokens are stored unencrypted here because the lab is a
 * short-lived harness for proving the risky parts on real phones. Plan 4 replaces it with the encrypted store.
 * Never log anything read from here.
 */
import type { AmazonLocale } from "../amazon/oauth";
import type { TokensLine } from "../schema/generated";

export const LAB_STORE_KEY = "dogear-lab-v1";
export const PENDING_AMAZON_TTL_MS = 15 * 60 * 1000;
const MAX_RESULTS = 200;

export type Provider = TokensLine["provider"];

export interface PendingAmazon {
  verifier: string;
  serial: string;
  locale: AmazonLocale;
  startedAt: number;
}

export interface Tallies {
  items: number;
  checkpoints: number;
  heartbeats: number;
  resumes: number;
  tokens: number;
  progress: number;
  warnings: number;
}

/** One lab run. Holds only op names, timings, counts and codes: never tokens, codes, emails or item data. */
export interface LabResult {
  op: string;
  at: string;
  elapsedMs: number;
  status: string;
  items?: number;
  tallies?: Tallies;
  detail?: Record<string, string | number | boolean | null>;
}

export interface LabState {
  pendingAmazon?: PendingAmazon;
  tokens: Partial<Record<Provider, Record<string, unknown>>>;
  results: LabResult[];
}

function empty(): LabState {
  return { tokens: {}, results: [] };
}

export function loadLab(): LabState {
  try {
    const raw = localStorage.getItem(LAB_STORE_KEY);
    if (!raw) return empty();
    const parsed = JSON.parse(raw) as Partial<LabState> | null;
    if (!parsed || typeof parsed !== "object") return empty();
    return {
      ...(parsed.pendingAmazon ? { pendingAmazon: parsed.pendingAmazon } : {}),
      tokens: parsed.tokens && typeof parsed.tokens === "object" ? parsed.tokens : {},
      results: Array.isArray(parsed.results) ? parsed.results : [],
    };
  } catch {
    return empty();
  }
}

export function saveLab(state: LabState): void {
  localStorage.setItem(LAB_STORE_KEY, JSON.stringify(state));
}

/** Read-modify-write against storage (the source of truth), so concurrent runs never lose each other's writes. */
export function updateLab(fn: (s: LabState) => LabState): LabState {
  const next = fn(loadLab());
  saveLab(next);
  return next;
}

export function saveTokens(provider: Provider, tokens: Record<string, unknown>): LabState {
  return updateLab((s) => ({ ...s, tokens: { ...s.tokens, [provider]: tokens } }));
}

export function dropTokens(provider: Provider): LabState {
  return updateLab((s) => {
    const tokens = { ...s.tokens };
    delete tokens[provider];
    return { ...s, tokens };
  });
}

export function addResult(result: LabResult): LabState {
  return updateLab((s) => ({ ...s, results: [...s.results, result].slice(-MAX_RESULTS) }));
}

export function setPendingAmazon(pending: PendingAmazon | undefined): LabState {
  return updateLab((s) => {
    const next: LabState = { tokens: s.tokens, results: s.results };
    if (pending) next.pendingAmazon = pending;
    return next;
  });
}

/**
 * The pending Amazon sign-in if it is still fresh. An expired one (over 15 minutes old) is cleared and reported
 * as `expired: true` so the page can say so.
 */
export function takePendingAmazon(now: number): { pending?: PendingAmazon; expired: boolean } {
  const { pendingAmazon } = loadLab();
  if (!pendingAmazon) return { expired: false };
  if (now - pendingAmazon.startedAt > PENDING_AMAZON_TTL_MS) {
    setPendingAmazon(undefined);
    return { expired: true };
  }
  return { pending: pendingAmazon, expired: false };
}

export function forgetEverything(): void {
  localStorage.removeItem(LAB_STORE_KEY);
}

/** The shareable export: results and the user agent. Deliberately never touches `tokens` or `pendingAmazon`. */
export function exportResults(state: LabState, userAgent: string): string {
  return JSON.stringify({ exportedAt: new Date().toISOString(), userAgent, results: state.results }, null, 2);
}
