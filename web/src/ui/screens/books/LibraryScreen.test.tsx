import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EngineApi, JobSnapshot, LibraryRetailerSummary, OwnedBook, RetailerReadiness, SyncStatus } from "../../../engine/api";
import { LibraryScreen } from "./LibraryScreen";
import { fakeEngine, loc, renderScreen, sampleEngine } from "./testUtils";

const HOUR = 3_600_000;
function sync(retailer: OwnedBook["retailer"], lastOkAt: number | null): SyncStatus {
  return { retailer, lastOkAt, lastFullOkAt: lastOkAt, lastAttemptAt: lastOkAt, lastAttemptOk: lastOkAt === null ? null : true, details: null };
}
function owned(title: string, retailer: OwnedBook["retailer"] = "audible"): OwnedBook {
  return {
    title, authors: "Owen Pryce", retailer, format: retailer === "kindle" ? "ebook" : "audiobook", ebookAsin: null,
    audiobookIsbn: null, imageUrl: null, firstSeen: Date.UTC(2026, 11, 4), lastSeen: Date.now(),
  };
}
function libraryFake(opts: {
  summary: LibraryRetailerSummary[];
  readiness?: RetailerReadiness[];
  books?: OwnedBook[];
  syncNow?: EngineApi["syncNow"];
}) {
  const library = vi.fn(async (q: { retailers?: string[]; window: { offset: number; limit: number } }) => {
    const all = (opts.books ?? []).filter((b) => !q.retailers || q.retailers.includes(b.retailer));
    return { items: all.slice(q.window.offset, q.window.offset + q.window.limit), total: all.length, offset: q.window.offset };
  });
  const engine = fakeEngine({
    librarySummary: async () => opts.summary,
    getRunGate: async () => ({ state: "ready", nextCheckAt: null, lastSucceededAt: null, retailers: opts.readiness ?? [] }),
    library,
    cancelJob: vi.fn(async () => {}),
    ...(opts.syncNow ? { syncNow: opts.syncNow } : {}),
  });
  return { engine, library };
}

describe("LibraryScreen", () => {
  it("shows every store's count and last-synced line under All", async () => {
    renderScreen(<LibraryScreen />, sampleEngine(), "/library");
    expect((await screen.findAllByText("1,675 books")).length).toBeGreaterThan(0);
    const perStore = screen.getByRole("region", { name: "Last synced" });
    expect(within(perStore).getByText("Audible")).toBeTruthy();
    expect(within(perStore).getByText(/Last synced 2h ago/)).toBeTruthy();
    // Kobo's sign-in expired: Reconnect; anonymous Chirp: ownership unknown.
    expect(within(perStore).getAllByText("Sign-in expired").length).toBeGreaterThan(0);
    expect(within(perStore).getByText("Ownership unknown")).toBeTruthy();
    expect(within(perStore).getByText("We can't see what you already own on Chirp")).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Owned books" })).toBeTruthy();
  });

  it("filters to one store from the tabs and keeps it in the URL", async () => {
    renderScreen(<LibraryScreen />, sampleEngine(), "/library");
    fireEvent.click(await screen.findByRole("radio", { name: /Audible/ }));
    await waitFor(() => expect(loc.search).toBe("?store=audible"));
    expect((await screen.findAllByText("1,240 books")).length).toBeGreaterThan(0);
    expect(screen.getByText("Owned on Audible")).toBeTruthy();
    const list = await screen.findByRole("list", { name: "Owned on Audible" });
    for (const card of within(list).getAllByRole("article")) expect(card.textContent).toContain("AUD");
  });

  it("says ownership is unknown for Chirp once, with one sign-in", async () => {
    renderScreen(<LibraryScreen />, sampleEngine(), "/library?store=chirp");
    expect(await screen.findByText("Ownership unknown")).toBeTruthy();
    await screen.findByText(/once we can read your library/);
    expect(screen.getAllByText("Ownership unknown").length).toBe(1);
    expect(screen.getAllByText(/We can't see what you already own on Chirp/).length).toBe(1);
    const signIns = screen.getAllByRole("link", { name: /^Sign in/ });
    expect(signIns.length).toBe(1);
    expect(signIns[0]!.getAttribute("href")).toBe("/settings/stores?connect=chirp");
  });

  it("offers one Sync now for a store that was never synced", async () => {
    const syncNow = vi.fn(async () => ({ ok: true as const, jobId: "j" }));
    const { engine } = libraryFake({
      summary: [{ retailer: "kindle", tracked: true, count: 0, sync: sync("kindle", null) }],
      readiness: [{ retailer: "kindle", provider: "amazon", tracked: true, status: "ready" }],
      syncNow,
    });
    renderScreen(<LibraryScreen />, engine, "/library?store=kindle");
    expect(await screen.findByText("Not synced yet")).toBeTruthy();
    // The headline already says it: no "Never synced" line under it.
    expect(screen.queryByText("Never synced")).toBeNull();
    await screen.findByText(/once we can read your library/);
    const buttons = screen.getAllByRole("button", { name: "Sync now: every wishlist and library" });
    expect(buttons.length).toBe(1);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(syncNow).toHaveBeenCalled());
  });

  it("shows an expired sign-in once, with one Reconnect", async () => {
    const { engine } = libraryFake({
      summary: [{ retailer: "kobo_ebook", tracked: true, count: 0, sync: sync("kobo_ebook", null) }],
      readiness: [{ retailer: "kobo_ebook", provider: "kobo", tracked: true, status: "expired" }],
    });
    renderScreen(<LibraryScreen />, engine, "/library?store=kobo_ebook");
    expect(await screen.findByText("Sign-in expired")).toBeTruthy();
    await screen.findByText(/once we can read your library/);
    expect(screen.getAllByRole("link", { name: /Reconnect/ }).length).toBe(1);
    expect(screen.queryByRole("button", { name: /Sync now/ })).toBeNull();
  });

  it("offers no Sync now for a store that isn't tracked", async () => {
    const { engine } = libraryFake({
      summary: [{ retailer: "kindle", tracked: false, count: 1, sync: sync("kindle", Date.now() - HOUR) }],
      readiness: [{ retailer: "kindle", provider: "amazon", tracked: false, status: "ready" }],
      books: [owned("Field Guide to Small Hours", "kindle")],
    });
    renderScreen(<LibraryScreen />, engine, "/library");
    const section = await screen.findByRole("region", { name: "Last synced" });
    expect(within(section).getByText("Not tracked")).toBeTruthy();
    expect(within(section).getByRole("link", { name: /^Manage Kindle/ }).getAttribute("href")).toBe("/settings/stores");
    expect(screen.queryByRole("button", { name: /Sync now/ })).toBeNull();
  });

  it("keeps Sync now in place, disabled, while a check runs", async () => {
    const { engine } = libraryFake({
      summary: [{ retailer: "audible", tracked: true, count: 1, sync: sync("audible", Date.now() - HOUR) }],
      readiness: [{ retailer: "audible", provider: "amazon", tracked: true, status: "ready" }],
      books: [owned("Field Guide to Small Hours")],
    });
    renderScreen(<LibraryScreen />, engine, "/library?store=audible");
    expect(await screen.findByRole("heading", { name: "Field Guide to Small Hours" })).toBeTruthy();
    // An owned audiobook opens its details on the audiobook.
    expect(screen.getByRole("link", { name: "Field Guide to Small Hours" }).getAttribute("href")).toMatch(/\?format=audiobook$/);
    act(() =>
      engine.emit({
        type: "job",
        job: {
          id: "c1", kind: "check", runId: 1, startedAt: Date.now(), status: "running", warnings: [], dealsFound: 0, summary: null,
          retailers: [{ retailer: "audible", phase: "prices", done: 1, total: 4, deals: 0, note: null }],
        },
      }),
    );
    expect(await screen.findByText("Checking prices…")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Sync now: every wishlist and library" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toMatch(/price check is running/);
  });

  it("drops the previous store's count from the phone heading while the next store loads", async () => {
    const { engine } = libraryFake({
      summary: [
        { retailer: "audible", tracked: true, count: 2, sync: sync("audible", Date.now() - HOUR) },
        { retailer: "kindle", tracked: true, count: 1, sync: sync("kindle", Date.now() - HOUR) },
      ],
      readiness: [
        { retailer: "audible", provider: "amazon", tracked: true, status: "ready" },
        { retailer: "kindle", provider: "amazon", tracked: true, status: "ready" },
      ],
      books: [owned("Field Guide to Small Hours"), owned("Wolves of the Low Tide"), owned("Paper Moons", "kindle")],
    });
    renderScreen(<LibraryScreen />, engine, "/library?store=audible");
    const heading = await screen.findByRole("heading", { level: 2, name: /Recently added/ });
    await waitFor(() => expect(heading.textContent).toContain("2 books"));
    fireEvent.click(screen.getByRole("radio", { name: /Kindle/ }));
    expect(screen.queryByText("2 books", { selector: "em" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: /Recently added/ }).textContent).toContain("1 book"));
  });

  it("shows live sync progress with Cancel, then refetches when the sync ends", async () => {
    const { engine, library } = libraryFake({
      summary: [{ retailer: "audible", tracked: true, count: 2, sync: sync("audible", Date.now() - 2 * HOUR) }],
      readiness: [{ retailer: "audible", provider: "amazon", tracked: true, status: "ready" }],
      books: [owned("Field Guide to Small Hours"), owned("Wolves of the Low Tide")],
    });
    renderScreen(<LibraryScreen />, engine, "/library?store=audible");
    expect(await screen.findByRole("heading", { name: "Field Guide to Small Hours" })).toBeTruthy();
    const job: JobSnapshot = {
      id: "s1", kind: "sync", runId: null, startedAt: Date.now(), status: "running", warnings: [], dealsFound: 0, summary: null,
      retailers: [{ retailer: "audible", phase: "library", done: 230, total: 1240, deals: 0, note: null }],
    };
    act(() => engine.emit({ type: "job", job }));
    expect(await screen.findByText("230 books so far…")).toBeTruthy();
    // Announced politely in the one-store view too.
    const live = [...document.querySelectorAll("[aria-live=polite]")].map((el) => el.textContent);
    expect(live).toContain("Syncing your Audible library");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(engine.cancelJob).toHaveBeenCalled());

    library.mockClear();
    act(() => engine.emit({ type: "job", job: { ...job, status: "succeeded" } }));
    await waitFor(() => expect(library).toHaveBeenCalled());
    expect(screen.queryByText("230 books so far…")).toBeNull();
  });

  it("refetches on the library topic", async () => {
    const { engine, library } = libraryFake({
      summary: [{ retailer: "audible", tracked: true, count: 1, sync: sync("audible", Date.now()) }],
      books: [owned("Bright Engines")],
    });
    renderScreen(<LibraryScreen />, engine, "/library");
    await screen.findByRole("heading", { name: "Bright Engines" });
    library.mockClear();
    act(() => engine.emit({ type: "data", topics: ["prices"] }));
    act(() => engine.emit({ type: "data", topics: ["library"] }));
    await waitFor(() => expect(library).toHaveBeenCalledTimes(1));
  });

  it("asks to connect a store when none is tracked", async () => {
    const { engine } = libraryFake({ summary: [] });
    renderScreen(<LibraryScreen />, engine, "/library");
    expect(await screen.findByText("No stores yet.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Connect a store" }).getAttribute("href")).toBe("/settings/stores");
  });

  it("shows an error with Try again when the library can't be read", async () => {
    let fail = true;
    const engine = fakeEngine({
      librarySummary: async () => [{ retailer: "audible", tracked: true, count: 1, sync: sync("audible", Date.now()) }],
      library: async () => {
        if (fail) throw new Error("db");
        return { items: [owned("Hollow Crown of Winter")], total: 1, offset: 0 };
      },
    });
    renderScreen(<LibraryScreen />, engine, "/library");
    expect(await screen.findByText("We couldn't load your library.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Hollow Crown of Winter" })).toBeTruthy();
  });

  it("offers Try again when the stores can't be read", async () => {
    let fail = true;
    const engine = fakeEngine({
      librarySummary: async () => {
        if (fail) throw new Error("db");
        return [{ retailer: "audible", tracked: true, count: 1, sync: sync("audible", Date.now()) }];
      },
      library: async () => ({ items: [owned("Hollow Crown of Winter")], total: 1, offset: 0 }),
    });
    renderScreen(<LibraryScreen />, engine, "/library");
    expect(await screen.findByText("We couldn't read your stores.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Owned across 1 store")).toBeTruthy();
    expect(screen.queryByText("We couldn't read your stores.")).toBeNull();
  });

  it("searches from the URL and clears the search", async () => {
    renderScreen(<LibraryScreen />, sampleEngine(), "/library?q=zzzzzz");
    expect(await screen.findByText("No books match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all books" }));
    await waitFor(() => expect(loc.search).toBe(""));
  });
});
