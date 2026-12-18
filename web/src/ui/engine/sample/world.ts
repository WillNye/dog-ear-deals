/**
 * The sample "world": every book, list, library and curated price the sample engine knows about. It is a pure
 * function of the seed, so the same seed always gives the same 252-book TBR and 1,240-book Audible library.
 */
import type { BookKey, ConcreteFormat, CustomDeal, CurrencyCode, LibraryExportKind, RetailerCode } from "../../../engine/api";
import { pick, rngFor, shuffled, type Rng } from "./random";
import { matchKey } from "./text";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Times of the two past runs in the onboarded preset, relative to the moment the sample was created. */
export const RUN1_AT = -17 * HOUR;
export const RUN2_AT = -(4 * HOUR + 48 * 60_000); // "Next check in 3h 12m"

// ---- The books from the design brief, plus a few named extras from the mockups ------------------------------------
const b = (title: string, authors: string): BookKey => ({ title, authors });
export const BRIEF = {
  lighthouse: b("The Lighthouse Cartographer", "Mara Ellison"),
  smallMap: b("A Small Map of Everything", "Teo Okafor"),
  salt: b("Salt & Static", "J. R. Whitlock"),
  orchard: b("The Quiet Orchard", "Hana Sato"),
  ferry: b("Notes from the Last Ferry", "Priya Raman"),
  crown: b("Hollow Crown of Winter", "Callum Reyes"),
  borrowed: b("Everything We Borrowed", "Lena Duarte"),
  rain: b("Ninety Days of Rain", "Sam Kowalski"),
} as const;
export const EXTRA = {
  glass: b("The Glass Archive", "Ruth Abara"),
  paperMoons: b("Paper Moons", "Ines Calder"),
  longTitle: b("The Extraordinarily Unhurried Voyage of the Lamplighter's Second Daughter", "Amara Nwosu-Hartley"),
  longAuthors: b("Small Rooms", "Felix Hartmann, Yuki Tanabe, Ines Okonkwo-Bramble"),
  fieldGuide: b("Field Guide to Small Hours", "Owen Pryce"),
  wolves: b("Wolves of the Low Tide", "Dara Finch"),
  lanterns: b("Lanterns for the Drowned", "Noor Haddad"),
  engines: b("Bright Engines", "Felix Amari"),
} as const;

// ---- Curated prices (USD minor units unless `currency`), so the Deals screen matches the mockups ------------------
/** `[hoursRelativeToCreation, price]`. A list-price segment from 90 days ago is implied. */
export type Seg = [number, number];
export interface CuratedPrice { retailer: RetailerCode; list: number; segs: Seg[]; currency?: CurrencyCode; deal?: CustomDeal }
const days = (n: number) => -n * 24;
/** Changed between the two past runs, so it counts as "New in last check". */
const NEW = -6;
const limited: CustomDeal = { type: "Limited-time deal", details: "Sale ends Dec 13", overridePriceEnforcement: false };
const daily: CustomDeal = { type: "Daily Deal", details: "Today only", overridePriceEnforcement: false };

export const CURATED: ReadonlyMap<string, CuratedPrice[]> = new Map<string, CuratedPrice[]>([
  [matchKey(BRIEF.lighthouse), [
    { retailer: "librofm", list: 1799, segs: [[days(35), 1699], [days(25), 1799], [NEW, 499]] },
    { retailer: "audible", list: 1799, segs: [[days(31), 1299], [days(20), 1799], [days(3), 749]] },
    { retailer: "chirp", list: 1799, segs: [[days(32), 399], [days(29), 1799], [days(2), 899]], deal: limited },
    { retailer: "kobo_audiobook", list: 2449, segs: [], currency: "CAD" },
  ]],
  [matchKey(BRIEF.smallMap), [
    { retailer: "kindle", list: 1499, segs: [[days(60), 999], [days(50), 1499], [NEW, 199]] },
    { retailer: "kobo_ebook", list: 1499, segs: [[days(5), 299]] },
    { retailer: "audible", list: 2499, segs: [] },
    { retailer: "chirp", list: 1999, segs: [[days(14), 1499]] },
    { retailer: "librofm", list: 2499, segs: [] },
  ]],
  [matchKey(BRIEF.salt), [
    { retailer: "chirp", list: 1995, segs: [[days(40), 999], [days(33), 1995], [NEW, 399]] },
    { retailer: "librofm", list: 1995, segs: [[days(4), 599]] },
    { retailer: "audible", list: 1995, segs: [[days(10), 1495]] },
  ]],
  [matchKey(BRIEF.orchard), [
    { retailer: "kobo_ebook", list: 2079, segs: [[days(6), 1099]], currency: "CAD" },
    { retailer: "kindle", list: 1499, segs: [[days(6), 849]] },
  ]],
  [matchKey(BRIEF.ferry), [
    { retailer: "audible", list: 1999, segs: [[days(45), 1399], [days(38), 1999], [NEW, 595]], deal: daily },
    { retailer: "chirp", list: 1999, segs: [[days(2), 699]] },
    { retailer: "librofm", list: 1999, segs: [] },
    { retailer: "kindle", list: 1299, segs: [] },
    { retailer: "kobo_ebook", list: 1299, segs: [[days(12), 999]] },
  ]],
  [matchKey(BRIEF.crown), [
    { retailer: "kindle", list: 1499, segs: [[days(8), 299]] },
    { retailer: "kobo_ebook", list: 1499, segs: [[days(8), 399]] },
  ]],
  [matchKey(BRIEF.borrowed), [
    { retailer: "librofm", list: 1999, segs: [[days(5), 699]] },
    { retailer: "audible", list: 1999, segs: [[days(5), 999]] },
    { retailer: "chirp", list: 1999, segs: [] },
    { retailer: "kindle", list: 1199, segs: [] },
    { retailer: "kobo_ebook", list: 1199, segs: [[days(20), 899]] },
  ]],
  [matchKey(BRIEF.rain), [
    { retailer: "kobo_ebook", list: 1399, segs: [[days(70), 899], [days(60), 1399], [days(9), 99]] },
    { retailer: "kindle", list: 1399, segs: [[days(9), 199]] },
    { retailer: "audible", list: 2199, segs: [] },
    { retailer: "librofm", list: 2199, segs: [] },
    { retailer: "chirp", list: 2199, segs: [[days(30), 1499]] },
  ]],
  [matchKey(EXTRA.glass), [
    { retailer: "audible", list: 2499, segs: [[days(15), 1399]] },
    { retailer: "kindle", list: 1399, segs: [] },
    { retailer: "librofm", list: 2499, segs: [] },
  ]],
  [matchKey(EXTRA.paperMoons), [
    { retailer: "kindle", list: 1299, segs: [[days(3), 299]] },
    { retailer: "kobo_ebook", list: 1299, segs: [] },
  ]],
]);

// ---- Generated titles and authors -----------------------------------------------------------------------------------
const ADJ = [
  "Quiet", "Hollow", "Silver", "Paper", "Borrowed", "Distant", "Second", "Small", "Last", "Northern", "Glass", "Bright",
  "Low", "Velvet", "Golden", "Broken", "Wild", "Patient", "Burning", "Hidden", "Sleeping", "Restless", "Crimson",
  "Amber", "Scattered", "Unfinished", "Gentle", "Iron", "Narrow", "Secret", "Vanishing", "Sunken", "Lonely", "Ordinary",
  "Midnight", "Painted", "Fallen", "Faraway", "Copper", "Tidal", "Wandering", "Salted",
];
const NOUN = [
  "Orchard", "Harbor", "Lantern", "Ferry", "Archive", "Engine", "Cartographer", "Map", "Garden", "Tide", "River",
  "Atlas", "Season", "Island", "Library", "Kingdom", "Signal", "Lighthouse", "Meadow", "Station", "Daughter", "Sister",
  "Witness", "Keeper", "Hour", "Letter", "Bridge", "Mountain", "Field", "Feather", "Mirror", "Compass", "Orbit",
  "House", "Shore", "Country", "Forest", "Circus", "Choir", "Clockmaker", "Observatory", "Valley", "Thread", "Promise",
  "Ember", "Shadow", "Moon", "Fox", "Wolf", "Heron", "Raven", "Orchid", "Comet", "Cellar", "Beekeeper", "Tailor",
];
const NUMBER = ["Seven", "Nine", "Twelve", "Forty", "A Hundred", "Three", "Eleven", "Thirty"];
const FIRST = [
  "Ada", "Bram", "Celia", "Dev", "Elif", "Farah", "Gideon", "Hollis", "Iris", "Jonah", "Kenji", "Lucia", "Marek",
  "Nadia", "Oren", "Petra", "Quinn", "Rosa", "Silas", "Tamsin", "Umar", "Vera", "Wren", "Ximena", "Yusuf", "Zora",
  "Aurelio", "Bea", "Cass", "Dalia", "Emeka", "Freya", "Greta", "Hugo", "Ilse", "Jun", "Kit", "Leona", "Milo",
  "Noemi", "Otis", "Priya", "Rafael", "Saoirse", "Theo", "Uma", "Viktor", "Willa", "Yara", "Zeke",
];
const LAST = [
  "Abernathy", "Baptiste", "Castellano", "Dunmore", "Eriksen", "Fairweather", "Gallo", "Halloran", "Ishikawa",
  "Jovanovic", "Kearney", "Lindqvist", "Marchetti", "Nakamura", "Okonkwo", "Pemberton", "Quintero", "Rasmussen",
  "Sandoval", "Thackeray", "Underhill", "Valdez", "Whitcombe", "Xu", "Yilmaz", "Zielinski", "Achebe", "Brennan",
  "Carvalho", "Delacroix", "Esposito", "Fontaine", "Grimaldi", "Hargreave", "Iversen", "Kowalczyk", "Lachance",
  "Moreau", "Novak", "Oyelaran", "Petrakis", "Rhee", "Strand", "Tanaka", "Ventura", "Wexley", "Yoon", "Zamora",
];

function plural(n: string): string {
  if (/[^aeiou]y$/.test(n)) return `${n.slice(0, -1)}ies`;
  if (/(s|x|ch|sh)$/.test(n)) return `${n}es`;
  if (n === "Wolf") return "Wolves";
  return `${n}s`;
}

function makeTitle(r: Rng): string {
  const a = pick(r, ADJ);
  const n = pick(r, NOUN);
  const m = pick(r, NOUN);
  switch (Math.floor(r() * 12)) {
    case 0: return `The ${a} ${n}`;
    case 1: return `${a} ${plural(n)}`;
    case 2: return `The ${n} of ${a} ${plural(m)}`;
    case 3: return `A ${n} for the ${m}`;
    case 4: return `${plural(n)} of the ${a} ${m}`;
    case 5: return `The Last ${n}`;
    case 6: return `Notes on a ${a} ${n}`;
    case 7: return `When the ${n} Comes Home`;
    case 8: return `${pick(r, NUMBER)} ${plural(n)}`;
    case 9: return `The ${n}'s ${m}`;
    case 10: return `Everything the ${n} Knew`;
    default: return `How to Build a ${n}`;
  }
}

function makeAuthor(r: Rng): string {
  const one = () => `${pick(r, FIRST)} ${pick(r, LAST)}`;
  const roll = r();
  if (roll < 0.07) return `${one()}, ${one()}`;
  if (roll < 0.11) return `${pick(r, FIRST)[0]}. ${pick(r, FIRST)[0]}. ${pick(r, LAST)}`;
  return one();
}

// ---- The world --------------------------------------------------------------------------------------------------------
export interface ExportSpec {
  kind: LibraryExportKind;
  displayName: string;
  filename: string;
  importedDaysAgo: number;
  toRead: BookKey[];
  other: BookKey[];        // rows that are read, currently reading or did-not-finish
}
export interface OwnedSeed { book: BookKey; format: ConcreteFormat; boughtDaysAgo: number }
export type SampleFileName =
  | "storygraph" | "storygraph-newer" | "goodreads" | "goodreads-newer" | "goodreads-book-club" | "hardcover" | "custom";
export interface World {
  seed: number;
  exports: ExportSpec[];                                  // StoryGraph 142, Goodreads 87, "Goodreads · book club" 23
  files: Record<SampleFileName, ExportSpec>;
  wishlists: Partial<Record<RetailerCode, BookKey[]>>;    // Audible 12, Libro.fm 6
  muted: BookKey[];
  libraries: Partial<Record<RetailerCode, OwnedSeed[]>>;  // Audible 1,240, Kindle 312, Libro.fm 86, Kobo eBooks 37
}

const worlds = new Map<number, World>();

export function worldFor(seed: number): World {
  const cached = worlds.get(seed);
  if (cached) return cached;
  const world = buildWorld(seed);
  worlds.set(seed, world);
  return world;
}

function buildWorld(seed: number): World {
  const named = [...Object.values(BRIEF), ...Object.values(EXTRA)];
  const taken = new Set(named.map((x) => x.title));
  const r = rngFor(seed, "titles");
  const pool: BookKey[] = [];
  while (pool.length < 1900) {
    const title = makeTitle(r);
    if (taken.has(title)) continue;
    taken.add(title);
    pool.push({ title, authors: makeAuthor(r) });
  }
  const take = (() => {
    let at = 0;
    return (n: number) => pool.slice(at, (at += n));
  })();

  // TBR: 252 distinct books. Groups chosen so the totals match the mockups (128 / 75 / 19 / 8 / 4, 18 on 2+ lists).
  const sgOnly = [BRIEF.smallMap, BRIEF.crown, BRIEF.rain, ...take(125)];
  const grOnly = [BRIEF.ferry, BRIEF.borrowed, EXTRA.glass, EXTRA.longTitle, ...take(71)];
  const bcOnly = [EXTRA.paperMoons, EXTRA.longAuthors, ...take(17)];
  const audibleOnly = take(8);
  const libroOnly = take(4);
  const sgGr = take(10);
  const sgBc = take(2);
  const grBc = take(2);
  const sgAudible = [BRIEF.lighthouse, BRIEF.orchard];
  const audibleLibro = [BRIEF.salt, ...take(1)];
  const sgNew = take(12);
  const grNew = take(8);
  const hcNew = take(14);
  const customNew = take(8);

  // Libraries.
  const audibleGen = take(1234);
  const kindleGen = take(190);
  const libroGen = take(86);
  const koboGen = take(37);
  const spread = (books: BookKey[], format: ConcreteFormat, from: number, to: number): OwnedSeed[] =>
    books.map((book, i) => ({ book, format, boughtDaysAgo: Math.round(from + ((to - from) * i) / Math.max(1, books.length)) }));
  const audible: OwnedSeed[] = [
    { book: EXTRA.fieldGuide, format: "audiobook", boughtDaysAgo: 7 },
    { book: EXTRA.wolves, format: "audiobook", boughtDaysAgo: 12 },
    { book: BRIEF.orchard, format: "audiobook", boughtDaysAgo: 20 },
    { book: EXTRA.lanterns, format: "audiobook", boughtDaysAgo: 25 },
    { book: EXTRA.engines, format: "audiobook", boughtDaysAgo: 39 },
    { book: BRIEF.crown, format: "audiobook", boughtDaysAgo: 45 },
    ...spread(audibleGen, "audiobook", 50, 2400),
  ];
  const kindle: OwnedSeed[] = [
    { book: BRIEF.lighthouse, format: "ebook", boughtDaysAgo: 11 },
    { book: EXTRA.fieldGuide, format: "ebook", boughtDaysAgo: 7 },
    ...spread([...audibleGen.slice(0, 120), ...kindleGen], "ebook", 30, 2600),
  ];
  const ordered = (xs: OwnedSeed[]) => xs.slice().sort((x, y) => x.boughtDaysAgo - y.boughtDaysAgo);

  const sg = shuffled(rngFor(seed, "sg"), [...sgOnly, ...sgGr, ...sgBc, ...sgAudible]);
  const gr = shuffled(rngFor(seed, "gr"), [...grOnly, ...sgGr, ...grBc]);
  const bc = shuffled(rngFor(seed, "bc"), [...bcOnly, ...sgBc, ...grBc]);
  const sgRead = audibleGen.slice(0, 176);
  const grRead = audibleGen.slice(100, 425);
  const bcRead = audibleGen.slice(400, 438);
  const sgMarkedRead = [BRIEF.crown, BRIEF.orchard, BRIEF.rain, sgOnly[3], sgGr[0]];
  const grMarkedRead = [grOnly[4], grOnly[5]];
  const grGone = [grOnly[6]];

  const spec = (kind: LibraryExportKind, displayName: string, filename: string, importedDaysAgo: number,
    toRead: BookKey[], other: BookKey[]): ExportSpec => ({ kind, displayName, filename, importedDaysAgo, toRead, other });
  const storygraph = spec("storygraph", "StoryGraph", "storygraph_export_2026-12-02.csv", 9, sg, sgRead);
  const goodreads = spec("goodreads", "Goodreads", "goodreads_library_export.csv", 44, gr, grRead);
  const bookClub = spec("goodreads", "Goodreads · book club", "goodreads_book_club.csv", 23, bc, bcRead);
  const files: Record<SampleFileName, ExportSpec> = {
    storygraph,
    goodreads,
    "goodreads-book-club": bookClub,
    "storygraph-newer": spec("storygraph", "StoryGraph", "storygraph_export_2026-12-11.csv", 0,
      [...sg.filter((x) => !sgMarkedRead.includes(x)), ...sgNew], [...sgRead, ...sgMarkedRead]),
    "goodreads-newer": spec("goodreads", "Goodreads", "goodreads_library_export (2).csv", 0,
      [...gr.filter((x) => !grMarkedRead.includes(x) && !grGone.includes(x)), ...grNew], [...grRead, ...grMarkedRead]),
    hardcover: spec("hardcover", "Hardcover", "hardcover_library.csv", 0, [...sgOnly.slice(10, 16), ...hcNew], audibleGen.slice(500, 510)),
    custom: spec("custom", "Spreadsheet", "my_tbr.csv", 0, [...grOnly.slice(10, 14), ...customNew], []),
  };

  return {
    seed,
    exports: [storygraph, goodreads, bookClub],
    files,
    wishlists: {
      audible: [...sgAudible, ...audibleLibro, ...audibleOnly],
      librofm: [...audibleLibro, ...libroOnly],
    },
    muted: [EXTRA.paperMoons, sgOnly[20], grOnly[20]],
    libraries: {
      audible: ordered(audible),
      kindle: ordered(kindle),
      librofm: spread(libroGen, "audiobook", 15, 900),
      kobo_ebook: spread(koboGen, "ebook", 60, 1400),
    },
  };
}

// ---- Sample CSV files --------------------------------------------------------------------------------------------------
const q = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const line = (cells: string[]) => cells.map(q).join(",");
const ymd = (daysAgo: number, sep: string) => {
  const d = new Date(Date.UTC(2026, 11, 11) - daysAgo * DAY);
  return [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, "0"), String(d.getUTCDate()).padStart(2, "0")].join(sep);
};
const isbn = (seed: number, book: BookKey) => {
  const r = rngFor(seed, "isbn", book.title);
  return `978${Array.from({ length: 10 }, () => Math.floor(r() * 10)).join("")}`;
};

/** A realistic export file for one of the sample lists, for tests, the gallery and "try a sample file". */
export function sampleExportFile(name: SampleFileName, seed = 1211): { name: string; text: string } {
  const s = worldFor(seed).files[name];
  const rows: { book: BookKey; toRead: boolean }[] = [
    ...s.toRead.map((book) => ({ book, toRead: true })),
    ...s.other.map((book) => ({ book, toRead: false })),
  ];
  const r = rngFor(seed, "csv", name);
  let out: string[] = [];
  switch (s.kind) {
    case "storygraph":
      out = [line(["Title", "Authors", "Contributors", "ISBN/UID", "Format", "Read Status", "Date Added", "Last Date Read",
        "Dates Read", "Read Count", "Moods", "Pace", "Star Rating", "Review", "Tags", "Owned?"])];
      for (const [i, { book, toRead }] of rows.entries()) {
        const status = toRead ? "to-read" : pick(r, ["read", "read", "read", "currently-reading", "did-not-finish"]);
        const title = i % 17 === 5 ? `${book.title}: A Novel` : book.title;
        out.push(line([title, book.authors, "", isbn(seed, book), pick(r, ["digital", "audio", "paperback"]), status,
          ymd(20 + i, "/"), status === "read" ? ymd(5 + i, "/") : "", "", status === "read" ? "1" : "0", "", "",
          status === "read" ? String(1 + Math.floor(r() * 5)) : "", "", "", "No"]));
      }
      break;
    case "goodreads":
      out = [line(["Book Id", "Title", "Author", "Author l-f", "Additional Authors", "ISBN", "ISBN13", "My Rating",
        "Average Rating", "Publisher", "Binding", "Number of Pages", "Year Published", "Original Publication Year",
        "Date Read", "Date Added", "Bookshelves", "Bookshelves with positions", "Exclusive Shelf", "My Review", "Spoiler",
        "Private Notes", "Read Count", "Owned Copies"])];
      for (const [i, { book, toRead }] of rows.entries()) {
        const [main, ...rest] = book.authors.split(", ");
        const parts = main.split(" ");
        const shelf = toRead ? "to-read" : pick(r, ["read", "read", "currently-reading"]);
        const title = i % 9 === 4 ? `${book.title} (${pick(r, ["Saltmarsh", "The Winter Court", "Harbor Lights"])}, #${1 + (i % 4)})` : book.title;
        const code = isbn(seed, book);
        out.push(line([String(40_000_000 + i * 7919), title, main, `${parts.slice(-1)[0]}, ${parts.slice(0, -1).join(" ")}`,
          rest.join(", "), `="${code.slice(3)}"`, `="${code}"`, shelf === "read" ? String(1 + Math.floor(r() * 5)) : "0",
          (3 + r() * 2).toFixed(2), "Harbor Lane Press", pick(r, ["Kindle Edition", "Paperback", "Audible Audio", "Hardcover"]),
          String(180 + Math.floor(r() * 400)), "2024", "2023", shelf === "read" ? ymd(10 + i, "/") : "", ymd(30 + i, "/"),
          shelf === "read" ? "" : shelf, `${shelf} (#${i + 1})`, shelf, "", "", "", shelf === "read" ? "1" : "0", "0"]));
      }
      break;
    case "hardcover":
      out = [line(["Title", "Author", "Status", "Rating", "Date Added", "Date Started", "Date Finished", "ISBN 13", "Pages"])];
      for (const [i, { book, toRead }] of rows.entries()) {
        out.push(line([book.title, book.authors, toRead ? "Want to Read" : "Read", toRead ? "" : "4.5", ymd(12 + i, "-"),
          "", toRead ? "" : ymd(3 + i, "-"), isbn(seed, book), String(200 + i * 3)]));
      }
      break;
    case "custom":
      out = [line(["Title", "Author", "Notes"])];
      for (const { book } of rows) out.push(line([book.title, book.authors, pick(r, ["", "from the book club", "gift idea", ""])]));
      break;
  }
  return { name: s.filename, text: `${out.join("\r\n")}\r\n` };
}
