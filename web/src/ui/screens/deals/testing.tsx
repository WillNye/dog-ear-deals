/* Test helpers for the Deals screen (imported by tests only). */
import { render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type {
  BookDetail, CurrencyCode, DealCard, DealsPage, DealsQuery, DisplayPrice, EngineApi, EngineEvent, EngineListener, JobSnapshot,
  Offer, RetailerCode, RunGate, Settings,
} from "../../../engine/api";
import { RETAILER_HOSTS, ToastProvider } from "../../components";
import { EngineProvider } from "../../engine/provider";
import { RunStatusProvider } from "../runs";

export function money(amount: number, currency: CurrencyCode = "USD"): DisplayPrice {
  const m = { amount, currency };
  return { charged: m, display: m, converted: false, unconvertible: false, ratesDate: "2026-12-10" };
}

export function offer(
  retailer: RetailerCode,
  price: number,
  list: number,
  o: { title?: string; authors?: string; at?: number; url?: string | null; display?: Partial<DisplayPrice>; qualifies?: boolean; runId?: number } = {},
): Offer {
  const at = o.at ?? Date.now() - 3_600_000;
  return {
    observation: {
      id: 1, runId: o.runId ?? 1, title: o.title ?? "Book", authors: o.authors ?? "Author", retailer,
      format: retailer === "audible" || retailer === "librofm" || retailer === "chirp" || retailer === "kobo_audiobook" ? "audiobook" : "ebook",
      currency: "USD", listPrice: list, currentPrice: price, observedAt: at, isInternal: false, isHeartbeat: false,
      productUrl: o.url === undefined ? `https://www.${RETAILER_HOSTS[retailer][0]}/${retailer}` : o.url, customDeal: null,
    },
    price: { ...money(price), ...o.display },
    list: money(list),
    discountPct: list > 0 ? Math.floor(((list - price) / list) * 100) : 0,
    qualifies: o.qualifies ?? true,
    foundAt: at,
  };
}

export function card(i: number, extra: Partial<DealCard> = {}): DealCard {
  const title = `Book ${String(i).padStart(3, "0")}`;
  const authors = `Author ${i}`;
  return {
    title,
    authors,
    format: "ebook",
    imageUrl: null,
    best: offer("kindle", 199 + i, 1499, { title, authors }),
    others: [offer("kobo_ebook", 299 + i, 1499, { title, authors })],
    ...extra,
  };
}

export const SETTINGS: Settings = {
  region: "us",
  trackedRetailers: ["kindle", "kobo_ebook", "audible"],
  criteria: { maxPrice: { amount: 1500, currency: "USD" }, minDiscountPct: 30 },
  memberships: { kindleUnlimited: false, audiblePlus: false, koboPlus: false },
  onboarding: { status: "finished", step: "first_check", sourcesPicked: [], updatedAt: 0 },
};

export interface FakeEngine extends EngineApi {
  emit(e: EngineEvent): void;
  calls: DealsQuery[];
}

/** A scripted engine: `deals` filters a fixed list by mode and search, everything else is canned. */
export function fakeEngine(opts: {
  all: DealCard[];
  latest?: DealCard[];
  deals?: (q: DealsQuery) => Promise<DealsPage>;
  gate?: Partial<RunGate>;
  settings?: Partial<Settings>;
  book?: (key: { title: string; authors: string }) => Promise<BookDetail | null>;
  latestRunId?: number;
}): FakeEngine {
  const listeners = new Set<EngineListener>();
  const calls: DealsQuery[] = [];
  const madeAt = Date.now();
  const page = (q: DealsQuery): DealsPage => {
    const base = q.mode === "latest" ? (opts.latest ?? []) : opts.all;
    const items = base.filter((c) => !q.search || c.title.toLowerCase().includes(q.search.toLowerCase()));
    let empty: DealsPage["empty"] = null;
    if (!base.length) empty = "none_qualifying";
    else if (!items.length) empty = "filtered_out";
    return {
      items: items.slice(q.window.offset, q.window.offset + q.window.limit),
      total: items.length,
      offset: q.window.offset,
      facets: { customDealTypes: [], retailers: ["kindle", "kobo_ebook"], formats: ["ebook"] },
      empty,
      latestRunId: opts.latestRunId ?? 1,
      ratesDate: "2026-12-10",
    };
  };
  // The latest job, as engine.status() reports it (the run status provider reads it when it mounts).
  let job: JobSnapshot | null = null;
  const engine = {
    calls,
    emit: (e: EngineEvent) => {
      if (e.type === "job") job = e.job;
      listeners.forEach((l) => l(e));
    },
    init: async () => ({}),
    status: async () => ({ proxyDisabled: false, job }),
    setVisible: async () => {},
    subscribe: async (l: EngineListener) => {
      listeners.add(l);
      return 1;
    },
    unsubscribe: async () => {},
    getJob: async () => null,
    getSettings: async () => ({ ...SETTINGS, ...opts.settings }),
    // Fixed when the engine is made, so the screen's clock (read later) sees at most 3h 12m left.
    getRunGate: async (): Promise<RunGate> => ({
      state: "cooldown", nextCheckAt: madeAt + 3 * 3_600_000 + 12 * 60_000, lastSucceededAt: madeAt - 2 * 3_600_000 - 60_000,
      retailers: [], ...opts.gate,
    }),
    // Like the engine: starts only when the gate is ready (tests override it to take a retry during the cooldown).
    startCheck: async () => {
      const state = opts.gate?.state ?? "cooldown";
      return state === "ready" ? { ok: true as const, jobId: "j1" } : { ok: false as const, reason: state };
    },
    tbrTotals: async () => ({ tbr: 64, multiList: 0, muted: 0 }),
    deals: (q: DealsQuery) => {
      calls.push(q);
      return opts.deals ? opts.deals(q) : Promise.resolve(page(q));
    },
    book: opts.book ?? (async () => null),
    setMuted: async () => {},
  };
  return engine as unknown as FakeEngine;
}

let currentUrl = "";
function LocationProbe() {
  const loc = useLocation();
  useEffect(() => {
    currentUrl = `${loc.pathname}${loc.search}`;
  });
  return null;
}
/** The path and search of the router's current location, as last rendered. */
export const lastUrl = () => currentUrl;

export function renderWith(ui: ReactNode, engine: EngineApi, url = "/deals") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <EngineProvider engine={engine}>
        <ToastProvider>
          {/* Like the app shell: the job (progress, run warnings) comes from the run status provider. */}
          <RunStatusProvider>
            {ui}
            <LocationProbe />
          </RunStatusProvider>
        </ToastProvider>
      </EngineProvider>
    </MemoryRouter>,
  );
}
