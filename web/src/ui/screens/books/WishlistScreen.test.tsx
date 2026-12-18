import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderCode, RetailerCode, RetailerReadiness, WishlistPage, WishlistRow } from "../../../engine/api";
import { asDesktop, fakeEngine, loc, renderScreen, sampleEngine } from "./testUtils";
import { WishlistScreen } from "./WishlistScreen";

const totals = { tbr: 2, multiList: 0, muted: 0 };
function row(title: string, extra: Partial<WishlistRow> = {}): WishlistRow {
  return {
    title, authors: "A. Writer", format: "audiobook", imageUrl: null, origins: [], muted: false, bestDeal: null,
    addedAt: 0, ...extra,
  };
}
function page(items: WishlistRow[], extra: Partial<WishlistPage> = {}): WishlistPage {
  return { items, total: items.length, offset: 0, totals, origins: [], empty: null, ...extra };
}

afterEach(() => {
  window.location.hash = "";
});

describe("WishlistScreen", () => {
  it("shows the TBR count, the tabs with counts, and book cards with origin chips", async () => {
    renderScreen(<WishlistScreen />, sampleEngine(), "/wishlist");
    expect(await screen.findByText("252 books")).toBeTruthy();
    const tabs = screen.getByRole("radiogroup", { name: "Show" });
    await waitFor(() => expect(within(tabs).getByRole("radio", { name: /On deal 8/ })).toBeTruthy());
    expect(within(tabs).getByRole("radio", { name: /All 252/ })).toBeTruthy();
    expect(within(tabs).getByRole("radio", { name: /Muted 3/ })).toBeTruthy();

    const list = await screen.findByRole("list", { name: "Wishlist" });
    const first = within(list).getAllByRole("article")[0];
    expect(within(first).getByRole("link")).toBeTruthy();
    expect(within(first).getByRole("list", { name: "On your lists" })).toBeTruthy();
  });

  it("writes the tab to the URL and lists only books on deal", async () => {
    renderScreen(<WishlistScreen />, sampleEngine(), "/wishlist");
    const tabs = await screen.findByRole("radiogroup", { name: "Show" });
    fireEvent.click(within(tabs).getByRole("radio", { name: /On deal/ }));
    await waitFor(() => expect(loc.search).toBe("?show=deal"));
    const list = await screen.findByRole("list", { name: "Wishlist" });
    await waitFor(() => expect(within(list).getAllByRole("article")).toHaveLength(8));
    for (const card of within(list).getAllByRole("article")) expect(card.textContent).toMatch(/% off/);
  });

  it("filters to one list from the URL (the Your lists link)", async () => {
    const engine = sampleEngine();
    const [first] = await engine.listExports();
    renderScreen(<WishlistScreen />, engine, `/wishlist?origin=export:${first.id}`);
    const list = await screen.findByRole("list", { name: "Wishlist" });
    await waitFor(() => expect(within(list).getAllByRole("article").length).toBeGreaterThan(0));
    for (const chips of within(list).getAllByRole("list", { name: "On your lists" })) {
      expect(within(chips).getByText(first.displayName)).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: `Source: ${first.displayName}` })).toBeTruthy();
  });

  it("lists muted books, and Track deals takes the book off the muted list", async () => {
    const engine = sampleEngine();
    renderScreen(<WishlistScreen />, engine, "/wishlist?show=muted");
    const list = await screen.findByRole("list", { name: "Wishlist" });
    await waitFor(() => expect(within(list).getAllByRole("article")).toHaveLength(3));
    fireEvent.click(within(list).getAllByRole("button", { name: /^Track deals for / })[0]!);
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Wishlist" })).getAllByRole("article")).toHaveLength(2));
    expect((await engine.tbrTotals()).muted).toBe(2);
  });

  it("mutes from the card, shows it at once, and Undo puts it back", async () => {
    const engine = sampleEngine();
    const spy = vi.spyOn(engine, "setMuted");
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    const list = await screen.findByRole("list", { name: "Wishlist" });
    const stop = (await within(list).findAllByRole("button", { name: /^Stop tracking deals for / }))[0]!;
    const title = stop.getAttribute("aria-label")!.replace("Stop tracking deals for ", "");
    fireEvent.click(stop);
    // Optimistic: the card flips to its muted state and offers the way back.
    expect(await within(list).findByRole("button", { name: `Track deals for ${title}` })).toBeTruthy();
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ title }), true);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ title }), false));
    expect(await within(screen.getByRole("list", { name: "Wishlist" })).findByRole("button", { name: `Stop tracking deals for ${title}` })).toBeTruthy();
  });

  it("keeps the muted state when the list refreshes before the write is acknowledged", async () => {
    const engine = sampleEngine();
    const real = engine.setMuted.bind(engine);
    const listeners: Parameters<typeof engine.subscribe>[0][] = [];
    const subscribe = engine.subscribe.bind(engine);
    vi.spyOn(engine, "subscribe").mockImplementation((l) => (listeners.push(l), subscribe(l)));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(engine, "setMuted").mockImplementation(async (k, m) => {
      await gate;
      return real(k, m);
    });
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    const list = await screen.findByRole("list", { name: "Wishlist" });
    const stop = (await within(list).findAllByRole("button", { name: /^Stop tracking deals for / }))[0]!;
    const title = stop.getAttribute("aria-label")!.replace("Stop tracking deals for ", "");
    fireEvent.click(stop);
    expect(await within(list).findByRole("button", { name: `Track deals for ${title}` })).toBeTruthy();
    // The engine announces a change and the list is read again while the write is still pending.
    act(() => listeners.forEach((l) => l({ type: "data", topics: ["wishlist"] })));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(screen.getByRole("list", { name: "Wishlist" })).getByRole("button", { name: `Track deals for ${title}` })).toBeTruthy();
    release();
    await waitFor(() => expect(screen.getByText(`Stopped tracking deals for “${title}”.`)).toBeTruthy());
    expect(within(screen.getByRole("list", { name: "Wishlist" })).getByRole("button", { name: `Track deals for ${title}` })).toBeTruthy();
  });

  it("says so, and reverts, when muting doesn't save", async () => {
    const engine = sampleEngine();
    vi.spyOn(engine, "setMuted").mockRejectedValue(new Error("db"));
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    const list = await screen.findByRole("list", { name: "Wishlist" });
    const stop = (await within(list).findAllByRole("button", { name: /^Stop tracking deals for / }))[0]!;
    const title = stop.getAttribute("aria-label")!.replace("Stop tracking deals for ", "");
    fireEvent.click(stop);
    expect(await screen.findByText("We couldn’t mute that book. Try again in a moment.")).toBeTruthy();
    expect(within(list).queryByRole("button", { name: `Track deals for ${title}` })).toBeNull();
    expect(within(list).getByRole("button", { name: `Stop tracking deals for ${title}` })).toBeTruthy();
  });

  it("says so when Track deals doesn't save", async () => {
    const engine = sampleEngine();
    vi.spyOn(engine, "setMuted").mockRejectedValue(new Error("db"));
    renderScreen(<WishlistScreen />, engine, "/wishlist?show=muted");
    const list = await screen.findByRole("list", { name: "Wishlist" });
    fireEvent.click((await within(list).findAllByRole("button", { name: /^Track deals for / }))[0]!);
    expect(await screen.findByText("We couldn’t unmute that book. Try again in a moment.")).toBeTruthy();
  });

  it("shows each source's sync state, Sync now, and the Chirp note", async () => {
    const engine = sampleEngine();
    const syncNow = vi.spyOn(engine, "syncNow");
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    const strip = await screen.findByRole("region", { name: "Sources and sync" });
    expect(within(strip).getByText("Audible wishlist")).toBeTruthy();
    expect(within(strip).getByText(/Last synced 2h ago/)).toBeTruthy();
    expect(within(strip).getByText("Chirp imports only books on sale.")).toBeTruthy();
    // Kobo's sign-in expired: Reconnect instead of Sync now.
    expect(within(strip).getByRole("link", { name: "Reconnect Kobo wishlist" }).getAttribute("href")).toBe("/settings/stores?connect=kobo");
    // Imported lists link to their card.
    expect(within(strip).getAllByRole("link", { name: /^Update / }).length).toBe(3);

    // Every source's Sync now syncs them all, and says so.
    const syncButtons = within(strip).getAllByRole("button", { name: "Sync now: every wishlist and library" });
    expect(screen.getByText(/Sync now refreshes every wishlist and library/, { selector: "p" })).toBeTruthy();
    fireEvent.click(syncButtons[0]!);
    await waitFor(() => expect(syncNow).toHaveBeenCalledTimes(1));
    // The running sync shows on the source and offers Cancel; Sync now waits, disabled.
    await waitFor(() => expect(within(strip).getAllByRole("button", { name: "Cancel" }).length).toBeGreaterThan(0));
    for (const b of within(strip).queryAllByRole("button", { name: "Sync now: every wishlist and library" })) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText("Syncing your wishlists")).toBeTruthy();
    engine.sample.dispose();
  });

  it("refetches when criteria change (the settings topic)", async () => {
    const engine = sampleEngine();
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    await screen.findByRole("list", { name: "Wishlist" });
    const spy = vi.spyOn(engine, "wishlist");
    const s = await engine.getSettings();
    await act(() => engine.updateSettings({ criteria: { ...s.criteria, minDiscountPct: 60 } }));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    // The tab count follows: fewer books qualify at 60%+ off.
    const tabs = screen.getByRole("radiogroup", { name: "Show" });
    await waitFor(() => expect(within(tabs).getByRole("radio", { name: /On deal/ }).textContent).not.toContain("8"));
  });

  it("shows the empty TBR state with Add books", async () => {
    renderScreen(<WishlistScreen />, sampleEngine("fresh"), "/wishlist");
    expect(await screen.findByText("Your TBR is empty.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add books" }).getAttribute("href")).toBe("/settings/lists");
  });

  it("explains a search with no matches and clears it", async () => {
    renderScreen(<WishlistScreen />, sampleEngine(), "/wishlist?q=zzzzzz");
    expect(await screen.findByText("No books match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(loc.search).toBe(""));
    expect(await screen.findByRole("list", { name: "Wishlist" })).toBeTruthy();
  });

  it("keeps the tab when clearing filters", async () => {
    renderScreen(<WishlistScreen />, sampleEngine(), "/wishlist?show=deal&q=zzzzzz");
    expect(await screen.findByText("No books match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(loc.search).toBe("?show=deal"));
  });

  it("shows only stores with a wishlist that are tracked or were synced, and Kobo once (the engine sends every retailer)", async () => {
    const never = { lastOkAt: null, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: null, details: null };
    const synced = { lastOkAt: Date.now() - 3_600_000, lastFullOkAt: null, lastAttemptAt: Date.now() - 3_600_000, lastAttemptOk: true, details: null };
    const statuses = [
      { retailer: "audible" as const, ...synced }, // untracked now, but synced before: its stored copy is kept
      { retailer: "kindle" as const, ...never }, // tracked, but Kindle has no wishlist
      { retailer: "chirp" as const, ...never },
      { retailer: "librofm" as const, ...never }, // untracked, never synced
      { retailer: "kobo_ebook" as const, ...synced },
      { retailer: "kobo_audiobook" as const, ...synced },
    ];
    const ready = (retailer: RetailerCode, provider: ProviderCode, tracked: boolean, status: RetailerReadiness["status"]) =>
      ({ retailer, provider, tracked, status });
    const engine = fakeEngine({
      wishlist: async () => page([row("Quiet Rooms")]),
      wishlistSyncStatus: async () => statuses,
      listExports: async () => [],
      getRunGate: async () => ({
        state: "ready", nextCheckAt: null, lastSucceededAt: null,
        retailers: [
          ready("audible", "amazon", false, "not_connected"), ready("kindle", "amazon", true, "ready"),
          ready("chirp", "chirp", true, "anonymous"), ready("librofm", "librofm", false, "not_connected"),
          ready("kobo_ebook", "kobo", true, "ready"), ready("kobo_audiobook", "kobo", true, "ready"),
        ],
      }),
    });
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    const strip = await screen.findByRole("region", { name: "Sources and sync" });
    await waitFor(() => expect(within(strip).getByText("Chirp wishlist")).toBeTruthy());
    const titles = within(strip).getAllByText(/ wishlist$/).map((e) => e.textContent);
    expect(titles).toEqual(["Audible wishlist", "Chirp wishlist", "Kobo wishlist"]);
  });

  it("keeps Sync now in place, disabled with the reason, while a check runs", async () => {
    const status = { retailer: "audible" as const, lastOkAt: Date.now() - 3_600_000, lastFullOkAt: null, lastAttemptAt: null, lastAttemptOk: true, details: null };
    const engine = fakeEngine({
      wishlist: async () => page([row("Quiet Rooms")]),
      wishlistSyncStatus: async () => [status],
      listExports: async () => [],
      getRunGate: async () => ({
        state: "ready", nextCheckAt: null, lastSucceededAt: null,
        retailers: [{ retailer: "audible", provider: "amazon", tracked: true, status: "ready" }],
      }),
    });
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    const strip = await screen.findByRole("region", { name: "Sources and sync" });
    expect(within(strip).getByText(/Last synced/)).toBeTruthy();
    act(() =>
      engine.emit({
        type: "job",
        job: {
          id: "c1", kind: "check", runId: 1, startedAt: Date.now(), status: "running", warnings: [], dealsFound: 0, summary: null,
          retailers: [{ retailer: "audible", phase: "prices", done: 3, total: 9, deals: 0, note: null }],
        },
      }),
    );
    expect(await within(strip).findByText("Checking prices…")).toBeTruthy();
    const button = within(strip).getByRole("button", { name: "Sync now: every wishlist and library" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toMatch(/price check is running/);
    // A check can't be cancelled from here.
    expect(within(strip).queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("writes search to the URL after typing", async () => {
    renderScreen(<WishlistScreen />, sampleEngine(), "/wishlist");
    const box = await screen.findByRole("searchbox", { name: "Search your wishlist" });
    fireEvent.change(box, { target: { value: "orchard" } });
    await waitFor(() => expect(loc.search).toBe("?q=orchard"));
  });

  it("shows an error with Try again", async () => {
    let fail = true;
    const engine = fakeEngine({
      wishlist: async () => {
        if (fail) throw new Error("db");
        return page([row("Back Again")]);
      },
    });
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    expect(await screen.findByText("We couldn't load your wishlist.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Back Again" })).toBeTruthy();
  });

  it("updates rows in place on data events, even under an open book sheet", async () => {
    let items = [row("First"), row("Second")];
    const engine = fakeEngine({ wishlist: async (q) => page(items.slice(q.window.offset, q.window.offset + q.window.limit), { total: items.length }) });
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    expect(await screen.findByRole("heading", { name: "Second" })).toBeTruthy();
    const list = screen.getByRole("list", { name: "Wishlist" });

    // Same rows, new state: swapped in place.
    items = [row("First"), row("Second", { muted: true })];
    act(() => engine.emit({ type: "data", topics: ["wishlist"] }));
    await waitFor(() => expect(screen.getByText("Muted")).toBeTruthy());

    // A book was added (a second event within the second is throttled to the end of it): it shows in the same list.
    items = [row("Brand New"), ...items];
    act(() => engine.emit({ type: "data", topics: ["tbr"] }));
    expect(await screen.findByRole("heading", { name: "Brand New" }, { timeout: 2500 })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Wishlist" })).toBe(list);
    expect(screen.queryByRole("status", { name: "Loading your wishlist" })).toBeNull();
  });

  it("refetches after a sync finishes", async () => {
    const wishlist = vi.fn(async () => page([row("Only")]));
    const engine = fakeEngine({ wishlist });
    renderScreen(<WishlistScreen />, engine, "/wishlist");
    await screen.findByRole("heading", { name: "Only" });
    wishlist.mockClear();
    const job = { id: "j1", kind: "sync" as const, runId: null, startedAt: 0, retailers: [], warnings: [], dealsFound: 0, summary: null };
    act(() => engine.emit({ type: "job", job: { ...job, status: "running" } }));
    act(() => engine.emit({ type: "job", job: { ...job, status: "succeeded" } }));
    await waitFor(() => expect(wishlist).toHaveBeenCalled());
  });

  describe("desktop", () => {
    let restore: () => void = () => {};
    afterEach(() => restore());

    it("pages with page and size in the URL", async () => {
      restore = asDesktop();
      renderScreen(<WishlistScreen />, sampleEngine(), "/wishlist?page=2&size=24");
      expect((await screen.findAllByText("Showing 25–48 of 252")).length).toBeGreaterThan(0);
      const list = screen.getByRole("list", { name: "Wishlist" });
      expect(within(list).getAllByRole("article")).toHaveLength(24);
      fireEvent.click(screen.getByRole("button", { name: /Next/ }));
      await waitFor(() => expect(loc.search).toBe("?page=3&size=24"));
    });

    it("keeps the page when data changes (no reset to page 1)", async () => {
      restore = asDesktop();
      const engine = sampleEngine();
      renderScreen(<WishlistScreen />, engine, "/wishlist?page=2");
      await screen.findAllByText("Showing 49–96 of 252");
      const s = await engine.getSettings();
      await act(() => engine.updateSettings({ criteria: { ...s.criteria, minDiscountPct: 50 } }));
      await new Promise((r) => setTimeout(r, 50));
      expect(loc.search).toBe("?page=2");
      expect(screen.getAllByText("Showing 49–96 of 252").length).toBeGreaterThan(0);
    });

    it("refreshes page 3 in place: the same grid, no skeleton, the page kept", async () => {
      restore = asDesktop();
      let items = Array.from({ length: 80 }, (_, i) => row(`Book ${i + 1}`));
      let hold: Promise<void> | null = null;
      const engine = fakeEngine({
        wishlist: async (q) => {
          if (hold) await hold;
          return page(items.slice(q.window.offset, q.window.offset + q.window.limit), { total: items.length });
        },
      });
      renderScreen(<WishlistScreen />, engine, "/wishlist?page=3&size=24");
      expect(await screen.findByRole("heading", { name: "Book 49" })).toBeTruthy();
      const list = screen.getByRole("list", { name: "Wishlist" });

      let release!: () => void;
      hold = new Promise((r) => (release = r));
      items = items.map((r, i) => (i === 48 ? { ...r, muted: true } : r));
      act(() => engine.emit({ type: "data", topics: ["wishlist"] }));
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByRole("status", { name: "Loading your wishlist" })).toBeNull();
      expect(screen.getByRole("list", { name: "Wishlist" })).toBe(list);
      expect(list.getAttribute("aria-busy")).toBeNull();
      hold = null;
      act(() => release());
      expect(await within(list).findByText("Muted")).toBeTruthy();
      expect(screen.getByRole("list", { name: "Wishlist" })).toBe(list);
      expect(loc.search).toBe("?page=3&size=24");
    });
  });
});
