import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, NavigationType } from "react-router-dom";
import { configure } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, DealsPage, DealsQuery, JobSnapshot } from "../../../engine/api";
import { createSampleEngine } from "../../engine/sample";
import { DealsScreen } from "./DealsScreen";
import { clearCollectionCache, encodeBookKey, NavTypeContext, ToastProvider } from "../../components";
import { EngineProvider } from "../../engine/provider";
import { dealId } from "./format";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PRICE_LINES_BLOCK_H } from "./PriceLines";
import { card, fakeEngine, lastUrl, money, offer, renderWith } from "./testing";

// The screen loads settings, counts and the list in parallel; give the first paint a little longer than 1 s.
configure({ asyncUtilTimeout: 3000 });

function sample(preset: "onboarded" | "fresh" = "onboarded") {
  return createSampleEngine({ storage: null, preset, reset: true, speed: 50 });
}

/** The deal card's title heading (the cover repeats the title as art). */
const findCard = (name: string, timeout = 1500) => screen.findByRole("heading", { level: 3, name }, { timeout });
const titles = () => screen.queryAllByRole("heading", { level: 3 }).map((h) => h.textContent);

function stubDesktop() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width: 900px"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

// The phone list saves a scroll snapshot per URL when it unmounts (after each test); every test here uses /deals.
beforeEach(() => clearCollectionCache());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("DealsScreen with the sample engine", () => {
  it("shows New in last check by default, with both counts, and switches to All active in the URL", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine);
    expect(await findCard("The Lighthouse Cartographer")).toBeTruthy();
    const modes = screen.getByRole("radiogroup", { name: "Show deals" });
    await waitFor(() => expect(within(modes).getByRole("radio", { name: /New in last check 4/ })).toBeTruthy());
    expect(within(modes).getByRole("radio", { name: /All active 8/ })).toBeTruthy();
    expect(titles()).toHaveLength(4);

    fireEvent.click(within(modes).getByRole("radio", { name: /All active/ }));
    await waitFor(() => expect(titles()).toHaveLength(8));
    expect(lastUrl()).toBe("/deals?mode=all");
    engine.sample.dispose();
  });

  it("shows a converted price as ≈ display (charged)", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    const title = await findCard("The Quiet Orchard");
    const article = title.closest("article")!;
    expect(article.textContent).toMatch(/≈ \$7\.\d\d\(CA\$10\.99\)/);
    engine.sample.dispose();
  });

  it("opens the deal sheet: ticket, BEST row, price history, View deal and Mute; Esc closes it", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    fireEvent.click(await screen.findByRole("button", { name: "The Lighthouse Cartographer" }));
    const dialog = await screen.findByRole("dialog", { name: "The Lighthouse Cartographer" });
    expect(lastUrl()).toContain("deal=");
    expect(within(dialog).getByText("Best at")).toBeTruthy();
    const rows = await within(dialog).findByRole("list", { name: "Current prices" });
    const best = within(rows).getAllByRole("listitem")[0];
    expect(best.textContent).toContain("Libro.fm");
    expect(best.textContent).toContain("Best");
    expect(within(rows).getAllByRole("listitem").length).toBeGreaterThan(1);
    expect(await within(dialog).findByRole("img", { name: /Price history, last 90 days/ })).toBeTruthy();
    // A line for every store with prices for this book and format, not just the cheapest.
    const lines = [...dialog.querySelectorAll("path[data-retailer]")].map((el) => el.getAttribute("data-retailer"));
    expect(lines).toEqual(["audible", "chirp", "librofm", "kobo_audiobook"]);
    const legend = within(dialog).getByRole("list", { name: "Stores on the chart" });
    expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      expect.arrayContaining(["Audible", "Chirp", "Libro.fm", "Kobo"]),
    );
    const view = within(dialog).getByRole("link", { name: /View deal on Libro\.fm/ });
    expect(view.getAttribute("href")).toMatch(/^https:/);
    expect(view.getAttribute("target")).toBe("_blank");
    expect(within(dialog).getByRole("button", { name: "Mute this book" })).toBeTruthy();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(lastUrl()).toBe("/deals?mode=all");
    engine.sample.dispose();
  });

  it("Book details opens the shared book route over Deals, on the deal's format", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    fireEvent.click(await screen.findByRole("button", { name: "Salt & Static" }));
    const dialog = await screen.findByRole("dialog", { name: "Salt & Static" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Book details/ }));
    expect(lastUrl()).toBe(`/book/${encodeBookKey({ title: "Salt & Static", authors: "J. R. Whitlock" })}?format=audiobook`);
    engine.sample.dispose();
  });

  it("refetches when criteria change (the engine only says 'settings')", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    await waitFor(() => expect(titles()).toHaveLength(8));
    const settings = await engine.getSettings();
    await act(() => engine.updateSettings({ criteria: { ...settings.criteria, minDiscountPct: 85 } }));
    await waitFor(() => expect(titles().length).toBeLessThan(8), { timeout: 3000 });
    expect(titles()).toContain("Ninety Days of Rain");
    engine.sample.dispose();
  });

  it("mutes from the card: the card becomes a muted row with Undo", async () => {
    const engine = sample();
    const spy = vi.spyOn(engine, "setMuted");
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    fireEvent.click(await screen.findByRole("button", { name: "Mute Salt & Static" }));
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ title: "Salt & Static" }), true);
    expect(await screen.findByText(/is muted/)).toBeTruthy();
    expect(await screen.findByText(/Muted “Salt & Static”/)).toBeTruthy();
    engine.sample.dispose();
  });

  it("says why when there's nothing on the TBR, and shows the setup card while setup is unfinished", async () => {
    const engine = sample("fresh");
    renderWith(<DealsScreen />, engine);
    expect(await screen.findByRole("heading", { name: "Nothing on your TBR yet." })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Add books/ }).getAttribute("href")).toBe("/settings/lists");
    expect(await screen.findByRole("heading", { name: "Finish setting up" })).toBeTruthy();
    // Nothing to search, and the empty state carries the action: no search box, no floating button.
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check for deals" })).toBeNull();
    // Not both at once: the install nudge waits until setup is done.
    expect(screen.queryByRole("complementary", { name: "Add to your home screen" })).toBeNull();
    engine.sample.dispose();
  });
});

describe("DealsScreen states", () => {
  it("shows skeletons while loading", async () => {
    const engine = fakeEngine({ all: [], deals: () => new Promise<DealsPage>(() => {}) });
    renderWith(<DealsScreen />, engine);
    expect(await screen.findByRole("status", { name: "Loading deals" })).toBeTruthy();
  });

  it("shows an error with Try again, which recovers", async () => {
    let fail = true;
    const base = fakeEngine({ all: [card(1)], latest: [card(1)] });
    const engine = fakeEngine({
      all: [card(1)],
      latest: [card(1)],
      deals: (q) => (fail && q.window.limit > 1 ? Promise.reject(new Error("boom")) : base.deals(q)),
    });
    renderWith(<DealsScreen />, engine);
    expect(await screen.findByText("We couldn’t load your deals.")).toBeTruthy();
    // The counts loaded, but a number beside the error would contradict it.
    const tabs = screen.getByRole("radiogroup", { name: "Show deals" });
    expect(tabs.textContent).toBe("New in last checkAll active");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await findCard("Book 001")).toBeTruthy();
    await waitFor(() => expect(tabs.textContent).toBe("New in last check1All active1"));
  });

  it("everything filtered out: Clear filters empties the search", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)] });
    renderWith(<DealsScreen />, engine, "/deals?q=zzz&format=ebook");
    expect(await screen.findByRole("heading", { name: "No deals match." })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await findCard("Book 001")).toBeTruthy();
    expect(lastUrl()).toBe("/deals");
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  });

  it("nothing new in the last check: says when we last checked and points to All active", async () => {
    const engine = fakeEngine({ all: [card(1), card(2)], latest: [] });
    renderWith(<DealsScreen />, engine);
    expect(await screen.findByRole("heading", { name: "Your TBR is playing hard to get." })).toBeTruthy();
    expect(await screen.findByText((_, el) => el?.tagName === "P" && /2 deals are still active\. We’ll peek again in 3h 1\dm\.$/.test(el.textContent ?? ""))).toBeTruthy();
    expect(screen.getByText("Last checked 2h ago")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Add books/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "See all active" }));
    expect(await findCard("Book 002")).toBeTruthy();
    expect(lastUrl()).toBe("/deals?mode=all");
  });

  it("fetches with the new filter and mode straight away, never the stale ones", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)] });
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    const listCalls = (from: number) => engine.calls.slice(from).filter((q) => q.window.limit > 1);

    let from = engine.calls.length;
    fireEvent.keyDown(screen.getByRole("button", { name: "Format" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Ebook" }));
    await waitFor(() => expect(lastUrl()).toBe("/deals?format=ebook"));
    await waitFor(() => expect(listCalls(from).length).toBeGreaterThan(0));
    expect(listCalls(from).every((q) => q.mode === "latest" && q.formats?.join() === "ebook")).toBe(true);

    from = engine.calls.length;
    fireEvent.click(screen.getByRole("radio", { name: /All active/ }));
    await waitFor(() => expect(lastUrl()).toBe("/deals?format=ebook&mode=all"));
    await waitFor(() => expect(listCalls(from).length).toBeGreaterThan(0));
    expect(listCalls(from).every((q) => q.mode === "all" && q.formats?.join() === "ebook")).toBe(true);
  });

  it("offers the install nudge once setup is done", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)] });
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    expect(screen.getByRole("complementary", { name: "Add to your home screen" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Finish setting up" })).toBeNull();
  });

  it("nothing on sale at all", async () => {
    const engine = fakeEngine({ all: [], latest: [] });
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    // The board's sentence, word for word.
    expect(
      await screen.findByText((_, el) => el?.tagName === "P" && el.textContent === "None of your 64 books are on sale today. We’ll peek again in 3h 12m."),
    ).toBeTruthy();
  });

  it("flags an unconvertible price instead of hiding it", async () => {
    const odd = card(1, {
      best: offer("kobo_ebook", 899, 1999, { display: { unconvertible: true, charged: { amount: 899, currency: "EUR" }, display: { amount: 899, currency: "EUR" } } }),
      others: [],
    });
    const engine = fakeEngine({ all: [odd], latest: [odd] });
    renderWith(<DealsScreen />, engine);
    const article = (await findCard("Book 001")).closest("article")!;
    expect(article.textContent).toContain("€8.99");
    expect(article.textContent).toContain("In EUR · no exchange rate yet");
  });

  it("debounces search into the URL (replace) and resets the page", async () => {
    const engine = fakeEngine({ all: Array.from({ length: 5 }, (_, i) => card(i)), latest: [] });
    renderWith(<DealsScreen />, engine, "/deals?mode=all&page=2");
    await findCard("Book 000");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Book 003" } });
    expect(lastUrl()).toBe("/deals?mode=all&page=2");
    await waitFor(() => expect(lastUrl()).toBe("/deals?mode=all&q=Book+003"));
    await waitFor(() => expect(titles()).toEqual(["Book 003"]));
  });

  it("Check for deals during the cooldown explains when the next check is", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)] });
    const start = vi.spyOn(engine, "startCheck");
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    fireEvent.click(screen.getByRole("button", { name: "Check for deals" }));
    expect(await screen.findByText(/Next check available in 3h 1\dm\./)).toBeTruthy();
    // The engine was asked: it has the last word.
    expect(start).toHaveBeenCalledWith({ skip: [] });
  });

  it("Check for deals skips a tracked store that isn't connected, and says so with a Connect", async () => {
    const engine = fakeEngine({
      all: [card(1)],
      latest: [card(1)],
      gate: {
        state: "ready",
        retailers: [
          { retailer: "kindle", provider: "amazon", tracked: true, status: "ready" },
          { retailer: "kobo_ebook", provider: "kobo", tracked: true, status: "not_connected" },
        ],
      },
    });
    const start = vi.spyOn(engine, "startCheck");
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    fireEvent.click(screen.getByRole("button", { name: "Check for deals" }));
    expect(await screen.findByText("Kobo isn’t connected, so we skipped it.")).toBeTruthy();
    expect(start).toHaveBeenCalledWith({ skip: ["kobo_ebook"] });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(lastUrl()).toBe("/settings/stores?connect=kobo"));
  });

  it("Check for deals starts a check when the gate is ready", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)], gate: { state: "ready" } });
    const start = vi.spyOn(engine, "startCheck");
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    fireEvent.click(screen.getByRole("button", { name: "Check for deals" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ skip: [] }));
  });

  it("marks deals that arrive during a check JUST NOW, and shows the run's progress", async () => {
    const list = [card(1)];
    const engine = fakeEngine({ all: list, latest: [] });
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    await findCard("Book 001");
    const listEl = screen.getByRole("list", { name: "All active deals" });
    const fresh = card(2);
    list.push(fresh);
    act(() => {
      engine.emit({
        type: "job",
        job: {
          id: "j1", kind: "check", runId: 2, startedAt: Date.now(), status: "running", warnings: [], dealsFound: 1, summary: null,
          retailers: [
            { retailer: "kindle", phase: "done", done: 1, total: 1, deals: 1, note: null },
            { retailer: "kobo_ebook", phase: "prices", done: 0, total: 1, deals: 0, note: null },
          ],
        },
      });
      engine.emit({ type: "deal", jobId: "j1", deal: fresh });
      engine.emit({ type: "data", topics: ["prices"] });
    });
    const article = (await findCard("Book 002", 3000)).closest("article")!;
    expect(article.textContent).toContain("Just now");
    expect(article.textContent).toContain("New"); // beside it, never instead of it
    // Refreshed in place: the same list, no skeleton on the way.
    expect(screen.getByRole("list", { name: "All active deals" })).toBe(listEl);
    expect(screen.getByRole("button", { name: /Checking for deals, 1 of 2 stores done/ })).toBeTruthy();
  });

  it("warns after a check where a store didn't answer", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)] });
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    act(() =>
      engine.emit({
        type: "job",
        job: {
          id: "j2", kind: "check", runId: 3, startedAt: Date.now(), status: "succeeded", warnings: [], dealsFound: 0, summary: null,
          retailers: [
            { retailer: "kindle", phase: "done", done: 1, total: 1, deals: 0, note: null },
            { retailer: "kobo_ebook", phase: "failed", done: 0, total: 1, deals: 0, note: null },
            { retailer: "audible", phase: "skipped", done: 0, total: 0, deals: 0, note: null },
          ],
        },
      }),
    );
    expect(await screen.findByText("Kobo didn’t answer this time.")).toBeTruthy();
    expect(screen.getByText(/1 of 2 retailers checked — deals below are still current/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss this warning" }));
    expect(screen.queryByText("Kobo didn’t answer this time.")).toBeNull();

    // Dismissed for that run: it doesn't come back on the next visit.
    cleanup();
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    expect(screen.queryByText("Kobo didn’t answer this time.")).toBeNull();
  });

  it("Retry Kobo checks only the stores that didn't answer", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)], gate: { state: "ready" } });
    const start = vi.spyOn(engine, "startCheck");
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    act(() =>
      engine.emit({
        type: "job",
        job: {
          id: "j3", kind: "check", runId: 4, startedAt: Date.now(), status: "succeeded", warnings: [], dealsFound: 0, summary: null,
          retailers: [
            { retailer: "kindle", phase: "done", done: 1, total: 1, deals: 0, note: null },
            { retailer: "kobo_ebook", phase: "failed", done: 0, total: 1, deals: 0, note: null },
            { retailer: "audible", phase: "done", done: 1, total: 1, deals: 0, note: null },
          ],
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Retry Kobo" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ skip: ["kindle", "audible"] }));
  });

  const koboFailed = (id: string): JobSnapshot => ({
    id, kind: "check", runId: 5, startedAt: Date.now(), status: "succeeded", warnings: [], dealsFound: 0, summary: null,
    retailers: [
      { retailer: "kindle", phase: "done", done: 1, total: 1, deals: 0, note: null },
      { retailer: "kobo_ebook", phase: "failed", done: 0, total: 1, deals: 0, note: null },
    ],
  });

  it("offers Retry exactly when the run panel does: not while checks are paused", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)], gate: { state: "paused" } });
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    act(() => engine.emit({ type: "job", job: koboFailed("j4") }));
    expect(await screen.findByText("Kobo didn’t answer this time.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry Kobo" })).toBeNull();
  });

  it("Retry during the cooldown asks the engine and shows its answer", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [card(1)] });
    const start = vi.spyOn(engine, "startCheck");
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    act(() => engine.emit({ type: "job", job: koboFailed("j5") }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry Kobo" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ skip: ["kindle"] }));
    expect(await screen.findByText(/Next check available in 3h 1\dm\./)).toBeTruthy();
  });

  it("opens a deal from the URL directly (reload) and shows when it has ended", async () => {
    const c = card(1);
    const detail: BookDetail = {
      title: c.title, authors: c.authors, imageUrl: null, format: "ebook", formats: ["ebook"], tbrFormats: ["ebook"], owned: [],
      origins: [], muted: false, offers: [offer("kindle", 1499, 1499, { qualifies: false })],
      summary: { lowestNow: money(1499), lowestNowRetailer: "kindle", retailerCount: 1, lowestEver: money(999), highestNow: money(1499), bestDiscountPct: 0 },
      history: [], range: "90d", ratesDate: null,
    };
    const engine = fakeEngine({ all: [], latest: [], book: async () => detail });
    renderWith(<DealsScreen />, engine, `/deals?deal=${encodeURIComponent(dealId(c))}`);
    const dialog = await screen.findByRole("dialog", { name: "Book 001" });
    expect(await within(dialog).findByText(/This deal has ended/)).toBeTruthy();
    expect(within(dialog).getByText("List")).toBeTruthy();
    // Closing a sheet this screen didn't open just drops the param.
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(lastUrl()).toBe("/deals"));
  });
});

describe("DealsScreen across visits and edge cases", () => {
  it("shows fresh deals after a change made while Deals was not mounted", async () => {
    const list = [card(1), card(2)];
    const engine = fakeEngine({ all: list, latest: list });
    renderWith(<DealsScreen />, engine);
    expect(await findCard("Book 002")).toBeTruthy();
    cleanup();
    clearCollectionCache();
    // A change elsewhere (a mute from Wishlist, say) while Deals is unmounted: no event reaches Deals.
    list.splice(1, 1);
    const before = engine.calls.length;
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    await waitFor(() => expect(engine.calls.length).toBeGreaterThan(before));
    expect(screen.queryByRole("heading", { level: 3, name: "Book 002" })).toBeNull();
    expect(within(screen.getByRole("radiogroup", { name: "Show deals" })).getByRole("radio", { name: /New in last check 1/ })).toBeTruthy();
  });

  it("re-reads a list restored by Back, so it is current too", async () => {
    const list = [card(1), card(2)];
    const engine = fakeEngine({ all: list, latest: list });
    const view = renderWith(<DealsScreen />, engine);
    await findCard("Book 002");
    view.unmount(); // saves the phone list's snapshot for the way back
    list.splice(1, 1);
    render(
      <MemoryRouter initialEntries={["/wishlist", "/deals"]} initialIndex={1}>
        <EngineProvider engine={engine}>
          <ToastProvider>
            <NavTypeContext.Provider value={NavigationType.Pop}>
              <DealsScreen />
            </NavTypeContext.Provider>
          </ToastProvider>
        </EngineProvider>
      </MemoryRouter>,
    );
    await findCard("Book 001");
    await waitFor(() => expect(screen.queryByRole("heading", { level: 3, name: "Book 002" })).toBeNull());
  });

  it("New on All active means found by the last check's run", async () => {
    const fresh = card(1, { best: offer("kindle", 199, 1499, { title: "Book 001", authors: "Author 1", runId: 7 }) });
    const older = card(2, { best: offer("kindle", 299, 1499, { title: "Book 002", authors: "Author 2", runId: 6 }), others: [] });
    const engine = fakeEngine({ all: [fresh, older], latest: [fresh], latestRunId: 7 });
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    expect((await findCard("Book 001")).closest("article")!.textContent).toContain("New");
    expect((await findCard("Book 002")).closest("article")!.textContent).not.toContain("New");
  });

  it("never shows a discount or a List price when the store gave no list price", async () => {
    const best = { ...offer("kindle", 499, 0, { title: "Book 001", authors: "Author 1" }), discountPct: 60 };
    const c = card(1, { best, others: [] });
    const engine = fakeEngine({ all: [c], latest: [c] });
    renderWith(<DealsScreen />, engine);
    const article = (await findCard("Book 001")).closest("article")!;
    expect(article.textContent).not.toMatch(/off|List/);
    fireEvent.click(within(article).getByRole("button", { name: "Book 001" }));
    const dialog = await screen.findByRole("dialog", { name: "Book 001" });
    const rows = await within(dialog).findByRole("list", { name: "Current prices" });
    expect(rows.textContent).not.toMatch(/List|−/);
    expect(within(dialog).queryByText(/% off/)).toBeNull();
  });

  it("a sheet whose prices fail to load says only that, and Try again recovers", async () => {
    const c = card(1);
    let fail = true;
    const detail: BookDetail = {
      title: c.title, authors: c.authors, imageUrl: null, format: "ebook", formats: ["ebook"], tbrFormats: ["ebook"], owned: [],
      origins: [], muted: false, offers: [c.best],
      summary: { lowestNow: c.best.price, lowestNowRetailer: "kindle", retailerCount: 1, lowestEver: null, highestNow: c.best.price, bestDiscountPct: 86 },
      history: [], range: "90d", ratesDate: null,
    };
    const engine = fakeEngine({ all: [], latest: [], book: () => (fail ? Promise.reject(new Error("boom")) : Promise.resolve(detail)) });
    renderWith(<DealsScreen />, engine, `/deals?deal=${encodeURIComponent(dealId(c))}`);
    const dialog = await screen.findByRole("dialog", { name: "Book 001" });
    expect(await within(dialog).findByText("We couldn’t load this deal’s prices.")).toBeTruthy();
    expect(within(dialog).queryByText(/has ended/)).toBeNull();
    expect(within(dialog).queryByText(/still current|deal above/)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /View deal/ })).toBeNull();
    fail = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText("Best at")).toBeTruthy();
  });

  it("the sheet shows Just now beside New, never instead of it", async () => {
    const list = [card(1)];
    const engine = fakeEngine({ all: list, latest: list });
    renderWith(<DealsScreen />, engine);
    await findCard("Book 001");
    const fresh = card(2);
    list.push(fresh);
    act(() => {
      engine.emit({ type: "deal", jobId: "j9", deal: fresh });
      engine.emit({ type: "data", topics: ["prices"] });
    });
    fireEvent.click(within((await findCard("Book 002", 3000)).closest("article")!).getByRole("button", { name: "Book 002" }));
    const dialog = await screen.findByRole("dialog", { name: "Book 002" });
    expect(within(dialog).getByText("New")).toBeTruthy();
    expect(within(dialog).getByText("Just now")).toBeTruthy();
  });

  it("a sheet opened from a URL tells New from its own prices and the last run", async () => {
    const detailFor = (runId: number): BookDetail => {
      const best = offer("kindle", 199, 1499, { title: "Book 001", authors: "Author 1", runId });
      return {
        title: "Book 001", authors: "Author 1", imageUrl: null, format: "ebook", formats: ["ebook"], tbrFormats: ["ebook"], owned: [],
        origins: [], muted: false, offers: [best],
        summary: { lowestNow: best.price, lowestNowRetailer: "kindle", retailerCount: 1, lowestEver: null, highestNow: best.price, bestDiscountPct: 86 },
        history: [], range: "90d", ratesDate: null,
      };
    };
    const url = `/deals?mode=all&deal=${encodeURIComponent(dealId(card(1)))}`;

    // Found by the last check (run 5): New. The list hasn't loaded the card, so this comes from the sheet's own prices.
    const other = [card(7)];
    let engine = fakeEngine({ all: other, latest: other, latestRunId: 5, book: async () => detailFor(5) });
    renderWith(<DealsScreen />, engine, url);
    let dialog = await screen.findByRole("dialog", { name: "Book 001" });
    await within(dialog).findByText("Best at");
    expect(within(dialog).getByText("New")).toBeTruthy();
    cleanup();

    // Found by an earlier run: not New.
    engine = fakeEngine({ all: other, latest: other, latestRunId: 5, book: async () => detailFor(4) });
    renderWith(<DealsScreen />, engine, url);
    dialog = await screen.findByRole("dialog", { name: "Book 001" });
    await within(dialog).findByText("Best at");
    expect(within(dialog).queryByText("New")).toBeNull();
  });

  it("a muted book's sheet says so and offers Unmute", async () => {
    const c = card(1);
    const detail: BookDetail = {
      title: c.title, authors: c.authors, imageUrl: null, format: "ebook", formats: ["ebook"], tbrFormats: ["ebook"], owned: [],
      origins: [], muted: true, offers: [c.best],
      summary: { lowestNow: c.best.price, lowestNowRetailer: "kindle", retailerCount: 1, lowestEver: null, highestNow: c.best.price, bestDiscountPct: 86 },
      history: [], range: "90d", ratesDate: null,
    };
    const engine = fakeEngine({ all: [], latest: [], book: async () => detail });
    const setMuted = vi.spyOn(engine, "setMuted");
    renderWith(<DealsScreen />, engine, `/deals?deal=${encodeURIComponent(dealId(c))}`);
    const dialog = await screen.findByRole("dialog", { name: "Book 001" });
    expect(await within(dialog).findByText(/is muted\. Its deals won’t show here\./)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Mute this book" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unmute" }));
    expect(setMuted).toHaveBeenCalledWith({ title: "Book 001", authors: "Author 1" }, false);
    expect(await screen.findByText(/Unmuted “Book 001”/)).toBeTruthy();
  });
});

describe("DealsScreen on desktop", () => {
  it("pages with ?page=&size=, a filter change goes back to page 1, and a live update keeps the page", async () => {
    stubDesktop();
    const list = Array.from({ length: 60 }, (_, i) => card(i));
    const engine = fakeEngine({ all: list, latest: [] });
    renderWith(<DealsScreen />, engine, "/deals?mode=all&size=24");
    await screen.findAllByText("Showing 1–24 of 60", {}, { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Page 2" }));
    await findCard("Book 024");
    expect(lastUrl()).toBe("/deals?mode=all&size=24&page=2");

    // A live update (new prices) refetches the same page instead of jumping to page 1.
    const before = engine.calls.length;
    act(() => engine.emit({ type: "data", topics: ["prices"] }));
    await waitFor(() => expect(engine.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(engine.calls.some((q: DealsQuery, i) => i >= before && q.window.offset === 24 && q.window.limit === 24)).toBe(true));
    expect(lastUrl()).toBe("/deals?mode=all&size=24&page=2");
    expect(screen.getByRole("heading", { level: 3, name: "Book 024" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Loading deals" })).toBeNull();

    // Sorting is a filter change: page 1.
    fireEvent.keyDown(screen.getByRole("button", { name: /Sort: Biggest discount/ }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Lowest price" }));
    await waitFor(() => expect(lastUrl()).toBe("/deals?mode=all&size=24&sort=price"));
    expect((await screen.findAllByText("Showing 1–24 of 60")).length).toBe(2);
  });
});

describe("Deals: store links, max price, price history per store, a sheet that holds still", () => {
  it("each deal links straight to the store's page in a new tab, without opening the sheet", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    const link = await screen.findByRole("link", { name: "Open The Lighthouse Cartographer on Libro.fm (new tab)" });
    expect(link.textContent).toBe("Libro.fm");
    expect(link.getAttribute("href")).toMatch(/^https:\/\/libro\.fm\//);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    // The link is its own element, outside the title's button that opens the sheet.
    expect(link.closest("button")).toBeNull();
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(lastUrl()).toBe("/deals?mode=all");
    // The rest of the card still opens the sheet.
    fireEvent.click(screen.getByRole("button", { name: "The Lighthouse Cartographer" }));
    expect(await screen.findByRole("dialog", { name: "The Lighthouse Cartographer" })).toBeTruthy();
    engine.sample.dispose();
  });

  it("the card says where else the book is on sale; the link names the best store", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [] });
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    const article = (await findCard("Book 001")).closest("article")!;
    expect(article.textContent).toContain("Also on Kobo$3.00");
    expect(within(article).getByRole("link", { name: "Open Book 001 on Kindle (new tab)" }).textContent).toBe("Kindle");
    // No store page: no link, and the text names the store instead.
    const noUrl = card(2, { best: offer("kindle", 201, 1499, { title: "Book 002", authors: "Author 2", url: null }), others: [] });
    cleanup();
    renderWith(<DealsScreen />, fakeEngine({ all: [noUrl], latest: [] }), "/deals?mode=all");
    const bare = (await findCard("Book 002")).closest("article")!;
    expect(within(bare).queryByRole("link")).toBeNull();
    expect(bare.textContent).toContain("on Kindle");
  });

  it("takes a typed max price into the URL once typing pauses, in minor units, and filters the list", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    await waitFor(() => expect(titles()).toHaveLength(8));
    const field = screen.getByRole("textbox", { name: "Max price" }) as HTMLInputElement;
    expect(field.value).toBe("");
    fireEvent.change(field, { target: { value: "5" } });
    expect(lastUrl()).toBe("/deals?mode=all");
    await waitFor(() => expect(lastUrl()).toBe("/deals?mode=all&max=500"));
    await waitFor(() => expect(titles()).toHaveLength(5));
    // Enter applies at once.
    fireEvent.change(field, { target: { value: "2.5" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(lastUrl()).toBe("/deals?mode=all&max=250");
    // Empty means any price.
    fireEvent.click(screen.getByRole("button", { name: "Clear max price" }));
    await waitFor(() => expect(lastUrl()).toBe("/deals?mode=all"));
    await waitFor(() => expect(titles()).toHaveLength(8));
    engine.sample.dispose();
  });

  it("says what's wrong with a max price that can't be one, and keeps the last good one", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [] });
    renderWith(<DealsScreen />, engine, "/deals?mode=all&max=599");
    await findCard("Book 001");
    const field = screen.getByRole("textbox", { name: "Max price" }) as HTMLInputElement;
    expect(field.value).toBe("5.99");
    fireEvent.change(field, { target: { value: "-3" } });
    expect((await screen.findByRole("alert")).textContent).toBe("Enter an amount up to $500.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    fireEvent.keyDown(field, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 650));
    expect(lastUrl()).toBe("/deals?mode=all&max=599");
    fireEvent.change(field, { target: { value: "9000" } });
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.change(field, { target: { value: "8" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the field follows the URL: Clear filters empties it", async () => {
    const engine = fakeEngine({ all: [card(1)], latest: [] });
    renderWith(<DealsScreen />, engine, "/deals?mode=all&q=zzz&max=1000");
    expect(await screen.findByRole("heading", { name: "No deals match." })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Max price" }) as HTMLInputElement).value).toBe("10");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Max price" }) as HTMLInputElement).value).toBe(""));
    expect(lastUrl()).toBe("/deals?mode=all");
  });

  it("the price history reads every store's price on a date, by arrow keys as well as pointer", async () => {
    const engine = sample();
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    fireEvent.click(await screen.findByRole("button", { name: "The Lighthouse Cartographer" }));
    const dialog = await screen.findByRole("dialog", { name: "The Lighthouse Cartographer" });
    const chart = await within(dialog).findByRole("group", { name: /Price history chart/ });
    const live = document.getElementById(chart.getAttribute("aria-describedby")!)!;
    fireEvent.focus(chart);
    await waitFor(() => expect(live.textContent).toMatch(/^Today: /));
    // Today: every store with an offer, cheapest first.
    expect(live.textContent).toMatch(/^Today: Libro\.fm \$4\.99, Audible \$7\.49, Chirp \$8\.99, Kobo /);
    fireEvent.keyDown(chart, { key: "Home" });
    expect(live.textContent).not.toMatch(/^Today/);
    expect(live.textContent!.split(": ")[1].split(", ")).toHaveLength(4);
    fireEvent.blur(chart);
    expect(live.textContent).toBe("");
    engine.sample.dispose();
  });

  it("keeps the sheet's layout while the book's details load: the chart's place is held at its full height", async () => {
    let release: (d: BookDetail | null) => void = () => {};
    const c = card(1);
    const engine = fakeEngine({ all: [c], latest: [], book: () => new Promise((r) => (release = r)) });
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    fireEvent.click(await screen.findByRole("button", { name: "Book 001" }));
    const dialog = await screen.findByRole("dialog", { name: "Book 001" });
    const placeholder = within(dialog).getByRole("status", { name: "Loading price history" });
    expect(placeholder.style.height).toBe(`${PRICE_LINES_BLOCK_H}px`);
    await act(async () => release(null));
  });

  // jsdom has no layout, so these guard the two CSS causes of the jitter measured in a browser (see the L5 report):
  // a sheet sized to its content (it moved when details arrived) and a notch sticking 7px out of the scroll area.
  it("layout guards: the deal sheet has a fixed height and a stable scrollbar gutter; perforation notches stay inside", () => {
    const dealSheetCss = readFileSync(resolve(process.cwd(), "src/ui/screens/deals/DealSheet.module.css"), "utf8");
    const perforationCss = readFileSync(resolve(process.cwd(), "src/ui/components/Perforation/Perforation.module.css"), "utf8");
    const rule = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)${sel.replace(".", "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule(dealSheetCss, ".sheet")).toMatch(/height: calc\(100dvh/);
    expect(dealSheetCss).toMatch(/\.sheet \{\s*height: min\(820px, calc\(100dvh - 96px\)\);/);
    expect(rule(dealSheetCss, ".body")).toContain("scrollbar-gutter: stable");
    expect(perforationCss).toMatch(/\.ticket::before \{\s*left: 0;/);
    expect(perforationCss).toMatch(/\.ticket::after \{\s*right: 0;/);
    expect(perforationCss).not.toMatch(/(left|right): -\d/);
  });
});

describe("Deals: only real store pages become links", () => {
  it("a deal whose product URL isn't the store's own https page gets no link, on the card or in the sheet", async () => {
    const bad = (url: string, i: number) =>
      card(i, { best: offer("kindle", 199 + i, 1499, { title: `Book 00${i}`, authors: `Author ${i}`, url }), others: [] });
    const engine = fakeEngine({
      all: [bad("javascript:alert(1)", 1), bad("http://www.amazon.com/dp/X", 2), bad("https://amazon.com.evil.example/dp/X", 3)],
      latest: [],
    });
    renderWith(<DealsScreen />, engine, "/deals?mode=all");
    for (const i of [1, 2, 3]) {
      const article = (await findCard(`Book 00${i}`)).closest("article")!;
      expect(within(article).queryByRole("link")).toBeNull();
      expect(article.textContent).toContain("on Kindle");
    }
    fireEvent.click(screen.getByRole("button", { name: "Book 001" }));
    const dialog = await screen.findByRole("dialog", { name: "Book 001" });
    expect(within(dialog).queryByRole("link")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "View deal" })).toBeTruthy();
  });
});
