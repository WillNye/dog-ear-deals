import { REGION_CURRENCY, RETAILER_FORMAT } from "../core";
import type { RetailerCode } from "../core";
import type { FxResponse, LibraryItem, OpRequest } from "../schema/generated";
import { FAKE_TOKENS, FAKE_WRONG_PASSWORD, line } from "./fakeTransport";
import type { FakeRoute, FakeStep } from "./fakeTransport";

export type ScenarioName = "happy" | "throttledKindle" | "authExpired" | "disabled" | "bigLibrary2000" | "midRunDrop";
export const SCENARIO_NAMES: readonly ScenarioName[] = [
  "happy", "throttledKindle", "authExpired", "disabled", "bigLibrary2000", "midRunDrop",
];

export const E2E_FX: FxResponse = {
  date: "2026-12-10",
  perEur: { USD: 1.05, GBP: 0.83, CAD: 1.47, AUD: 1.62, NZD: 1.79, JPY: 162, INR: 89.5, BRL: 6.1 },
};

/** 32-bit FNV-1a, unsigned. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function owned(retailer: RetailerCode, format: LibraryItem["format"], n: number, title: string, authors: string): LibraryItem {
  return {
    retailer, format, title, authors, imageUrl: null,
    ebookAsin: format === "ebook" ? `B0${fnv1a(`${retailer}:${n}`).toString(16).toUpperCase().padStart(8, "0")}` : null,
    audiobookIsbn: format === "audiobook" ? `979${String(fnv1a(`${retailer}:${n}`)).padStart(10, "0")}` : null,
  };
}

export const LIBRARY_FIXTURE: Readonly<Record<RetailerCode, LibraryItem[]>> = {
  audible: [
    owned("audible", "audiobook", 1, "The Glass Orchard", "Neve Hallam"),
    owned("audible", "audiobook", 2, "Embers of Tallow Bay", "Corin Ashby"),
    owned("audible", "audiobook", 3, "A Map of Quiet Rooms", "Odile Marsh"),
  ],
  kindle: [
    owned("kindle", "ebook", 1, "The Clockmaker's Heir", "Tamsin Rook"),
    owned("kindle", "ebook", 2, "Harrow and Thistle", "Eamon Pike"),
    owned("kindle", "ebook", 3, "Winter at Fennel Cross", "Lise Brandt"),
  ],
  chirp: [
    owned("chirp", "audiobook", 1, "Lanterns Over Marrow Sound", "Bram Okoye"),
    owned("chirp", "audiobook", 2, "The Salt Cartographer", "Yara Lindqvist"),
    owned("chirp", "audiobook", 3, "Thirteen Doors to Dusk", "Hollis Wren"),
  ],
  librofm: [
    owned("librofm", "audiobook", 1, "Understory", "Maren Castellan"),
    owned("librofm", "audiobook", 2, "The Last Beekeeper of Ashgrove", "Pell Duarte"),
    owned("librofm", "audiobook", 3, "Paper Moons", "Ines Calloway"),
  ],
  kobo_ebook: [
    owned("kobo_ebook", "ebook", 1, "Tidewrack", "Sorrel Finch"),
    owned("kobo_ebook", "ebook", 2, "The Ninth Lamp", "Dara Vance"),
    owned("kobo_ebook", "ebook", 3, "Foxglove Season", "Isolde Mackay"),
  ],
  kobo_audiobook: [
    owned("kobo_audiobook", "audiobook", 1, "Beneath the Kestrel Moon", "Rafe Alder"),
    owned("kobo_audiobook", "audiobook", 2, "Cinder and Sparrow", "Wren Taggart"),
    owned("kobo_audiobook", "audiobook", 3, "The Quiet Cartwright", "Mira Osei"),
  ],
};

export const WISHLIST_FIXTURE: Readonly<Partial<Record<RetailerCode, LibraryItem[]>>> = {
  audible: [owned("audible", "audiobook", 11, "The Lamplighter's Debt", "Cass Verrall")],
  chirp: [owned("chirp", "audiobook", 11, "Ravens of the Lower Fen", "Odette Prior")],
  librofm: [owned("librofm", "audiobook", 11, "Moss and Marrow", "Tobin Keane")],
  kobo_ebook: [owned("kobo_ebook", "ebook", 11, "The Saltwater Atlas", "Petra Lund")],
  kobo_audiobook: [owned("kobo_audiobook", "audiobook", 11, "Hollow Hill Hymns", "Jonah Ferris")],
};

// Item and arg shapes follow Plan 2's proxy contracts (proxy/dogear_proxy/contracts.py): batch args are
// `books: { key, title, authors }[]` (kobo.search adds `format`), `kindle.price` takes `asins[]` and `librofm.price`
// `isbns[]`; outcomes echo `key`. Item data keeps null values, as the proxy dumps models without exclude_none.

type Args = Record<string, unknown>;
const argsOf = (req: OpRequest): Args => ((req as { args?: Args }).args ?? {}) as Args;

/** The keys a batch op's outcomes echo: book keys, or the ASINs / ISBNs themselves. */
function keysOf(req: OpRequest): string[] {
  const a = argsOf(req);
  if (Array.isArray(a.books)) return (a.books as { key: string }[]).map((b) => b.key);
  if (Array.isArray(a.asins)) return a.asins as string[];
  if (Array.isArray(a.isbns)) return a.isbns as string[];
  return [];
}

/** A `done.state` as Plan 2's `DoneState` dumps it: every key present, null where unset. */
function doneState(p: { more?: boolean; incremental?: boolean; syncToken?: string; onlyOnSale?: boolean; newestAsin?: string }): Record<string, unknown> {
  return { more: null, incremental: null, syncToken: null, onlyOnSale: null, ...p };
}

function libraryRoute(retailers: RetailerCode[], state: Record<string, unknown> | null): FakeRoute {
  return () => [
    ...retailers.flatMap((r) => LIBRARY_FIXTURE[r].map((i) => line.item({ ...i }))),
    line.progress(retailers.flatMap((r) => LIBRARY_FIXTURE[r]).length),
    line.checkpoint("lib-1"),
    line.done(state),
  ];
}

function wishlistRoute(retailers: RetailerCode[], state: Record<string, unknown> | null = null): FakeRoute {
  return () => [
    ...retailers.flatMap((r) => (WISHLIST_FIXTURE[r] ?? []).map((i) => line.item({ ...i }))),
    line.done(state),
  ];
}

function lookupRoute(id: "ebookAsin" | "audiobookIsbn"): FakeRoute {
  return (req) => [
    ...keysOf(req).map((key) => {
      const h = fnv1a(key);
      const value = id === "ebookAsin" ? `B0${h.toString(16).toUpperCase().padStart(8, "0")}` : `979${String(h).padStart(10, "0")}`;
      return line.item({
        key, status: "found", reason: null, imageUrl: null,
        ebookAsin: id === "ebookAsin" ? value : null, audiobookIsbn: id === "audiobookIsbn" ? value : null,
      });
    }),
    line.done(),
  ];
}

function priceRoute(retailerOf: (req: OpRequest) => RetailerCode, name: string): FakeRoute {
  return (req) => {
    const retailer = retailerOf(req);
    const currency = retailer === "chirp" ? "USD" : REGION_CURRENCY[req.locale as keyof typeof REGION_CURRENCY];
    return [
      ...keysOf(req).map((key) => {
        const h = fnv1a(key);
        const base = { key, retailer, format: RETAILER_FORMAT[retailer], altPrice: null, imageUrl: null };
        if (h % 7 === 0) {
          return line.item({
            ...base, status: "unknown", reason: "not_found", currency: null, listPrice: null, currentPrice: null,
            plusCatalog: null, productUrl: null,
          });
        }
        const listPrice = 1000 + (h % 2000);
        const currentPrice = h % 3 === 0 ? Math.floor(listPrice * 0.4) : listPrice;
        return line.item({
          ...base, status: "priced", reason: null, currency, listPrice, currentPrice,
          plusCatalog: retailer === "audible" ? false : null, productUrl: `https://example.com/${name}/${key}`,
        });
      }),
      line.done(),
    ];
  };
}

const koboRetailer = (req: OpRequest): RetailerCode => (argsOf(req).format === "audiobook" ? "kobo_audiobook" : "kobo_ebook");

function signInRoute(provider: "chirp" | "librofm"): FakeRoute {
  return (req) =>
    argsOf(req).password === "wrong" || argsOf(req).password === FAKE_WRONG_PASSWORD
      ? [line.error("auth_expired")]
      : [line.tokens(provider, { ...FAKE_TOKENS[provider] }), line.done()];
}

function buildHappy(): Record<string, FakeRoute> {
  return {
    "audible.library": libraryRoute(["audible"], null),
    // Kindle's next marker is done.state.newestAsin (the newest purchase: the library is read newest first).
    "kindle.library": libraryRoute(["kindle"], doneState({ incremental: false, newestAsin: LIBRARY_FIXTURE.kindle[0].ebookAsin ?? undefined })),
    "chirp.library": libraryRoute(["chirp"], null),
    "librofm.library": libraryRoute(["librofm"], null),
    "kobo.library": libraryRoute(["kobo_ebook", "kobo_audiobook"], doneState({ incremental: false, syncToken: "kobo-sync-1" })),
    "audible.wishlist": wishlistRoute(["audible"]),
    // Chirp's wishlist lists only the books on sale (Plan 2: done.state.onlyOnSale).
    "chirp.wishlist": wishlistRoute(["chirp"], doneState({ onlyOnSale: true })),
    "librofm.wishlist": wishlistRoute(["librofm"]),
    "kobo.wishlist": wishlistRoute(["kobo_ebook", "kobo_audiobook"]),
    "kindle.findAsins": lookupRoute("ebookAsin"),
    "librofm.findIsbns": lookupRoute("audiobookIsbn"),
    "audible.search": priceRoute(() => "audible", "audible"),
    "kindle.price": priceRoute(() => "kindle", "kindle"),
    "chirp.search": priceRoute(() => "chirp", "chirp"),
    "librofm.price": priceRoute(() => "librofm", "librofm"),
    "kobo.search": priceRoute(koboRetailer, "kobo"),
    "amazon.register": (req) => [line.tokens("amazon", { ...FAKE_TOKENS.amazon, locale: req.locale }), line.done()],
    "chirp.signIn": signInRoute("chirp"),
    "librofm.signIn": signInRoute("librofm"),
    "kobo.activateStart": () => [
      line.item({
        activationUrl: "https://www.kobo.com/activate", code: "DOGEAR",
        pollUrl: "https://auth.kobobooks.com/ActivateOnWeb/poll/fake", deviceId: "fake-device", serialNumber: "fake-serial",
      }),
      line.done(),
    ],
    "kobo.activatePoll": (_req, callIndex) =>
      callIndex === 0
        ? [line.item({ status: "pending" }), line.done()]
        : [line.tokens("kobo", { ...FAKE_TOKENS.kobo }), line.item({ status: "complete" }), line.done()],
    "amazon.deregister": () => [line.done()],
    "system.ping": () => [line.done()],
  };
}

const ALL_OPS = Object.keys(buildHappy());

function bigKindleLibrary(): FakeStep[] {
  const out: FakeStep[] = [];
  for (let page = 1; page <= 40; page++) {
    for (let k = 0; k < 50; k++) {
      const n = (page - 1) * 50 + k + 1;
      out.push(line.item({
        retailer: "kindle", format: "ebook", title: `Fictional Volume ${n}`, authors: "Quin Marlow",
        ebookAsin: `B0BIG${String(n).padStart(5, "0")}`, audiobookIsbn: null, imageUrl: null,
      }));
    }
    out.push(line.progress(page * 50, 2000), line.checkpoint(`p${page}`));
  }
  out.push(line.done(doneState({ incremental: false, newestAsin: "B0BIG00001" }))); // the newest: the first item's ASIN
  return out;
}

function midRunDropRoute(base: FakeRoute): FakeRoute {
  return async (req, callIndex) => {
    const all = (await base(req, callIndex)).filter((s) => !("type" in s && s.type === "done"));
    const half = Math.ceil(all.length / 2);
    if (req.cursor === "drop-1") return [...all.slice(half), line.done()];
    return [...all.slice(0, half), line.checkpoint("drop-1"), line.error("upstream_error", true)];
  };
}

function build(name: ScenarioName): Record<string, FakeRoute> {
  const routes = buildHappy();
  switch (name) {
    case "happy":
      break;
    case "throttledKindle":
      routes["kindle.price"] = () => [line.error("throttled", true)];
      routes["kindle.findAsins"] = () => [line.error("throttled", true)];
      break;
    case "authExpired":
      for (const op of ["kobo.library", "kobo.wishlist", "kobo.search"]) routes[op] = () => [line.error("auth_expired")];
      break;
    case "disabled":
      for (const op of ALL_OPS) routes[op] = () => [line.error("disabled")];
      break;
    case "bigLibrary2000":
      routes["kindle.library"] = () => bigKindleLibrary();
      break;
    case "midRunDrop":
      routes["audible.search"] = midRunDropRoute(routes["audible.search"] as FakeRoute);
      break;
  }
  return routes;
}

export const scenarios: Record<ScenarioName, Record<string, FakeRoute>> = {
  happy: build("happy"),
  throttledKindle: build("throttledKindle"),
  authExpired: build("authExpired"),
  disabled: build("disabled"),
  bigLibrary2000: build("bigLibrary2000"),
  midRunDrop: build("midRunDrop"),
};
