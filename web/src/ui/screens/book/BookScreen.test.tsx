import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, Route, Routes, useLocation, type Location } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, BookKey, ConnectionView, EngineApi, EngineListener, Settings } from "../../../engine/api";
import { BookLink, encodeBookKey } from "../../components";
import { EngineProvider } from "../../engine/provider";
import { AppRoutes } from "../../routes";
import { BookScreen } from "./BookScreen";
import { DAY, NOW, connections, converted, detail, offer, point, price, settings } from "./testData";

const KEY: BookKey = { title: "The Lighthouse Cartographer", authors: "Mara Ellison" };
const PATH = `/book/${encodeBookKey(KEY)}`;

interface Fake {
  engine: EngineApi;
  book: ReturnType<typeof vi.fn>;
  setMuted: ReturnType<typeof vi.fn>;
  emit: (topics: string[]) => void;
}

function fakeEngine(o: { detail?: BookDetail | null | (() => BookDetail | null | Promise<never>); settings?: Settings; connections?: ConnectionView[] } = {}): Fake {
  const listeners: EngineListener[] = [];
  const book = vi.fn(async (_k: BookKey, q: { format?: string; range: string }) => {
    const d = typeof o.detail === "function" ? await o.detail() : o.detail === undefined ? detail() : o.detail;
    return d && { ...d, format: (q.format as BookDetail["format"]) ?? d.format, range: q.range as BookDetail["range"] };
  });
  const setMuted = vi.fn(async () => {});
  const engine = {
    // The app shell starts the engine before any screen renders.
    init: vi.fn(async () => ({ ready: true, driver: "memory", schemaVersion: 1, proxyDisabled: false, job: null, error: null })),
    book,
    setMuted,
    getSettings: vi.fn(async () => o.settings ?? settings()),
    listConnections: vi.fn(async () => o.connections ?? connections()),
    subscribe: vi.fn(async (l: EngineListener) => {
      listeners.push(l);
      return listeners.length;
    }),
    unsubscribe: vi.fn(async () => {}),
  } as unknown as EngineApi;
  return {
    engine,
    book,
    setMuted,
    emit: (topics) => act(() => listeners.forEach((l) => l({ type: "data", topics: topics as never }))),
  };
}

let location: Location | null = null;
function LocationProbe() {
  const loc = useLocation();
  useEffect(() => {
    location = loc;
  });
  return null;
}

function renderPage(fake: Fake, url = PATH) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <EngineProvider engine={fake.engine}>
        <Routes>
          <Route path="/book/:key" element={<BookScreen presentation="page" now={() => NOW} />} />
          <Route path="*" element={<p>Elsewhere</p>} />
        </Routes>
        <LocationProbe />
      </EngineProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  location = null;
});

describe("BookScreen", () => {
  it("shows a skeleton, then the book with every store's price and the reason for it", async () => {
    renderPage(fakeEngine());
    expect(screen.getByRole("status", { name: "Loading book details" })).toBeTruthy();
    expect(await screen.findByRole("heading", { level: 1, name: "The Lighthouse Cartographer" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Loading book details" })).toBeNull();

    const list = screen.getByRole("list", { name: "Prices by store" });
    const cards = within(list).getAllByRole("article");
    expect(cards.map((c) => c.getAttribute("data-reason"))).toEqual(["best", "qualifies", "aboveMax", "noDiscount"]);
    expect(within(cards[0]).getByText("Qualifies · best price")).toBeTruthy();
    expect(within(cards[0]).getByText("Best")).toBeTruthy();
    expect(within(cards[0]).getByText("72% off")).toBeTruthy();
    expect(within(cards[2]).getByText("Above your $8 limit")).toBeTruthy();
    expect(within(cards[2]).getByText("Sale ends Dec 13")).toBeTruthy();
    expect(within(cards[2]).getByText("We can't see what you already own on Chirp")).toBeTruthy();
    expect(within(cards[3]).getByText("At list price")).toBeTruthy();
    expect(within(cards[3]).getByText("No discount today")).toBeTruthy();
    // Converted: "≈ $17.80 (CA$24.49)", spoken as about/charged.
    expect(within(cards[3]).getByText("≈ $17.80")).toBeTruthy();
    expect(within(cards[3]).getByText(/\(CA\$24\.49\)/)).toBeTruthy();
    expect(within(cards[3]).getByText("about $17.80, charged CA$24.49")).toBeTruthy();
    expect(within(cards[0]).getByRole("link", { name: /Open on Libro\.fm/ }).getAttribute("target")).toBe("_blank");
    expect(within(cards[3]).getByRole("link", { name: /Open on Kobo/ })).toBeTruthy();

    // Header: owned note, origins, watch state, rule.
    expect(screen.getByText((_, el) => el?.tagName === "P" && el.textContent === "You own the ebook on Kindle")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "On your lists" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "StoryGraph",
      "Audible wishlist",
    ]);
    expect(screen.getByText("Watching")).toBeTruthy();
    expect(screen.getByText("Under $8 · 30%+ off")).toBeTruthy();

    // Summary and the history readout (Today, cheapest first) plus the screen-reader table.
    const summary = screen.getByRole("region", { name: "Price summary" });
    expect(within(summary).getByText("$4.99")).toBeTruthy();
    expect(within(summary).getByText((_, el) => el?.tagName === "EM" && el.textContent === "Libro.fm · 72% off")).toBeTruthy();
    expect(within(summary).getByText("$3.99")).toBeTruthy();
    expect(within(summary).getByText("90-day median")).toBeTruthy();
    // On a deal: the hot "Best now" and the cover's fold (the owned-format test checks they're gone).
    expect(summary.querySelector("[class*=hot]")).not.toBeNull();
    expect(document.querySelector("[class*=cvOn]")).not.toBeNull();
    const history = await screen.findByRole("region", { name: "Price history" });
    expect(within(history).getByText("Today")).toBeTruthy();
    expect(within(history).getByRole("table", { name: "Price history by store, 90 days" })).toBeTruthy();
  });

  it("flags an unconvertible price instead of hiding it", async () => {
    const unconv = price(2449, "CAD", { unconvertible: true });
    const d = detail({ offers: [offer("kobo_audiobook", unconv, price(4999, "CAD"), { qualifies: true })], history: [] });
    renderPage(fakeEngine({ detail: d }));
    const card = (await screen.findAllByRole("article"))[0];
    expect(within(card).getAllByText("CA$24.49").length).toBeGreaterThan(0);
    expect(within(card).queryByText(/≈/)).toBeNull();
    expect(within(card).getByText(/No exchange rate for CAD yet/)).toBeTruthy();
    expect(within(card).getByText("Qualifies · best price")).toBeTruthy();
  });

  it("shows no stamp or struck list price when the store gave no list price", async () => {
    const d = detail({ offers: [offer("audible", price(499), price(0))], history: [] });
    renderPage(fakeEngine({ detail: d }));
    const card = (await screen.findAllByRole("article"))[0];
    expect(within(card).getAllByText("$4.99").length).toBeGreaterThan(0);
    expect(within(card).queryByText(/% off/)).toBeNull();
    expect(within(card).queryByText(/List price/)).toBeNull();
    expect(within(card).getByText("No list price to compare")).toBeTruthy();
  });

  it("switches format and range through the URL and refetches", async () => {
    const fake = fakeEngine();
    renderPage(fake);
    await screen.findByRole("heading", { level: 1 });
    fireEvent.click(screen.getByRole("radio", { name: /Ebook/ }));
    await waitFor(() => expect(location?.search).toBe("?format=ebook"));
    await waitFor(() => expect(fake.book).toHaveBeenLastCalledWith(KEY, { format: "ebook", range: "90d" }));

    fireEvent.click(await screen.findByRole("radio", { name: "1 year" }));
    await waitFor(() => expect(location?.search).toBe("?format=ebook&range=1y"));
    await waitFor(() => expect(fake.book).toHaveBeenLastCalledWith(KEY, { format: "ebook", range: "1y" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Price history by store, 1 year" })).toBeTruthy());
  });

  it("shows an owned format quietly, with a way back to the other format", async () => {
    const fake = fakeEngine({ detail: () => detail({ offers: [], history: [] }) });
    renderPage(fake, `${PATH}?format=ebook`);
    expect(await screen.findByText("Not watching the ebook")).toBeTruthy();
    expect(screen.getByText("We don't watch prices for a format you already own.")).toBeTruthy();
    // The owned note wins over Watching: no Stop watching for a format that isn't watched.
    expect(screen.queryByRole("button", { name: "Stop watching" })).toBeNull();
    expect(screen.getByText("In your Kindle library")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Price history" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "See audiobook prices" }));
    await waitFor(() => expect(location?.search).toBe("?format=audiobook"));
  });

  it("stops and resumes watching, keeping the history", async () => {
    const fake = fakeEngine();
    renderPage(fake);
    fireEvent.click(await screen.findByRole("button", { name: "Stop watching" }));
    await waitFor(() => expect(fake.setMuted).toHaveBeenCalledWith(KEY, true));
    expect(await screen.findByText("Not watching")).toBeTruthy();
    expect(screen.getByText(/History is always kept/)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Watch again" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Watch again" }));
    await waitFor(() => expect(fake.setMuted).toHaveBeenLastCalledWith(KEY, false));
  });

  it("says so in the watch block when Stop watching doesn't save", async () => {
    const fake = fakeEngine();
    fake.setMuted.mockImplementation(async () => {
      throw new Error("nope");
    });
    renderPage(fake);
    fireEvent.click(await screen.findByRole("button", { name: "Stop watching" }));
    expect(await screen.findByText("That didn't save. Try again.")).toBeTruthy();
    expect(screen.getByText("Watching")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop watching" })).toBeTruthy();
  });

  it("never presents an owned format as a deal: own the ebook on Kindle, Kobo has a qualifying ebook offer", async () => {
    const list = price(1499);
    const d = detail({
      format: "ebook",
      owned: [{ retailer: "kindle", format: "ebook" }],
      offers: [offer("kobo_ebook", price(399), list, { qualifies: true })],
      summary: { lowestNow: price(399), lowestNowRetailer: "kobo_ebook", retailerCount: 1, lowestEver: price(399), highestNow: price(399), bestDiscountPct: 73 },
      history: [{ retailer: "kobo_ebook", points: [point(NOW - 20 * DAY, price(1499), list), point(NOW - 2 * DAY, price(399), list)] }],
    });
    renderPage(fakeEngine({ detail: d }), `${PATH}?format=ebook`);
    const cards = await screen.findAllByRole("article");
    const kobo = cards.find((c) => within(c).queryByText("Kobo eBooks"))!;
    expect(kobo.getAttribute("data-reason")).toBe("ownedFormat");
    // The price stays, as plain information.
    expect(within(kobo).getAllByText("$3.99").length).toBeGreaterThan(0);
    expect(within(kobo).getByText("You already own the ebook")).toBeTruthy();
    expect(screen.queryByText("Best")).toBeNull();
    expect(screen.queryByText(/Qualifies/)).toBeNull();
    const summary = screen.getByRole("region", { name: "Price summary" });
    expect(within(summary).getByText("Kobo eBooks")).toBeTruthy();
    expect(within(summary).queryByText(/% off/)).toBeNull();
    expect(document.querySelector("[class*=hot]")).toBeNull();
    expect(document.querySelector("[class*=cvOn]")).toBeNull();
  });

  it("says plainly when a format has no prices at all, and keeps the switch", async () => {
    renderPage(fakeEngine({ detail: detail({ offers: [], history: [] }) }));
    expect(await screen.findByText("No audiobook prices yet.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Ebook/ })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Price summary" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "See ebook prices" }));
    await waitFor(() => expect(location?.search).toBe("?format=ebook"));
  });

  it("selects the tapped format at once and shows it loading", async () => {
    let calls = 0;
    const fake = fakeEngine({ detail: () => (++calls === 1 ? detail() : new Promise<never>(() => {})) });
    renderPage(fake);
    await screen.findByRole("heading", { level: 1 });
    fireEvent.click(screen.getByRole("radio", { name: /Ebook/ }));
    await waitFor(() => expect(screen.getByRole("radio", { name: /Ebook/ }).getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByRole("radio", { name: /Ebook/ }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("radio", { name: /Audiobook/ }).getAttribute("aria-checked")).toBe("false");
  });

  it("keeps the loaded page with a small warning when a background refresh fails", async () => {
    let calls = 0;
    const fake = fakeEngine({ detail: () => (++calls === 1 ? detail() : Promise.reject(new Error("offline"))) });
    renderPage(fake);
    await screen.findByRole("heading", { level: 1, name: "The Lighthouse Cartographer" });
    fake.emit(["prices"]);
    expect(await screen.findByText("We couldn't refresh these prices. This is what we had a moment ago.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "The Lighthouse Cartographer" })).toBeTruthy();
    expect(screen.queryByText("We couldn't load this book.")).toBeNull();
  });

  it("refetches when the criteria change (the settings topic)", async () => {
    const fake = fakeEngine();
    renderPage(fake);
    await screen.findByRole("heading", { level: 1 });
    const calls = fake.book.mock.calls.length;
    fake.emit(["runs"]);
    fake.emit(["settings"]);
    await waitFor(() => expect(fake.book.mock.calls.length).toBe(calls + 1));
  });

  it("says when there is only one price so far, or none", async () => {
    const one = detail({ history: [{ retailer: "audible", points: [point(NOW - 2 * 3_600_000, price(749), price(1799))] }] });
    const { unmount } = renderPage(fakeEngine({ detail: one }));
    expect(await screen.findByText("One price so far.")).toBeTruthy();
    expect(screen.getByText(/We first checked this book today/)).toBeTruthy();
    unmount();

    renderPage(fakeEngine({ detail: detail({ history: [] }) }));
    expect(await screen.findByText("No price history yet.")).toBeTruthy();
  });

  it("shows not found for an unknown book or a broken link, keeping a page heading", async () => {
    renderPage(fakeEngine({ detail: null }));
    expect(await screen.findByRole("heading", { name: "We can't find this book." })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Book details" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to your wishlist" })).toBeTruthy();
  });

  it("does not ask the engine about a link that isn't a book key", async () => {
    const fake = fakeEngine();
    renderPage(fake, "/book/abc123");
    expect(await screen.findByRole("heading", { name: "We can't find this book." })).toBeTruthy();
    expect(fake.book).not.toHaveBeenCalled();
  });

  it("shows an error with Try again", async () => {
    let fail = true;
    const fake = fakeEngine({ detail: () => (fail ? Promise.reject(new Error("db")) : detail()) });
    renderPage(fake);
    expect(await screen.findByText("We couldn't load this book.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "The Lighthouse Cartographer" })).toBeTruthy();
  });

  it("formats prices for the region, converted with the charged price", async () => {
    const gbp = converted(630, "GBP", 799, "USD");
    const d = detail({ offers: [offer("chirp", gbp, converted(1420, "GBP", 1799, "USD"), { qualifies: true })], history: [] });
    renderPage(fakeEngine({ detail: d, settings: settings({ region: "uk", criteria: { maxPrice: { amount: 700, currency: "GBP" }, minDiscountPct: 30 } }) }));
    const card = (await screen.findAllByRole("article"))[0];
    expect(within(card).getByText("≈ £6.30")).toBeTruthy();
    expect(within(card).getByText(/\(US\$7\.99\)/)).toBeTruthy();
  });
});

describe("BookScreen as a sheet", () => {
  it("opens over the list with an h2 title, keeps the sheet on range changes, and returns focus on close", async () => {
    const fake = fakeEngine();
    render(
      <MemoryRouter initialEntries={["/wishlist"]}>
        <EngineProvider engine={fake.engine}>
          <AppRoutes />
          <BookLink bookKey={encodeBookKey(KEY)}>Open the book</BookLink>
          <LocationProbe />
        </EngineProvider>
      </MemoryRouter>,
    );
    await screen.findByRole("heading", { level: 1, name: "Wishlist" });
    const link = screen.getByRole("link", { name: "Open the book" });
    link.focus();
    fireEvent.click(link);

    const dialog = await screen.findByRole("dialog", { name: "Book details" });
    expect(await within(dialog).findByRole("heading", { level: 2, name: "The Lighthouse Cartographer" })).toBeTruthy();
    expect(within(dialog).queryByRole("link", { name: "Wishlist" })).toBeNull();

    fireEvent.click(await within(dialog).findByRole("radio", { name: "All" }));
    await waitFor(() => expect(location?.search).toBe("?range=all"));
    expect(screen.getByRole("dialog", { name: "Book details" })).toBe(dialog);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(location?.pathname).toBe("/wishlist");
    await waitFor(() => expect(document.activeElement).toBe(link));
  });

  it("renders as a full page on a direct load", async () => {
    render(
      <MemoryRouter initialEntries={[PATH]}>
        <EngineProvider engine={fakeEngine().engine}>
          <AppRoutes />
        </EngineProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "The Lighthouse Cartographer" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The page's own way back (the shell's nav links share the name).
    expect(screen.getAllByRole("link", { name: "Wishlist" }).some((a) => a.closest("main") !== null)).toBe(true);
  });
});
