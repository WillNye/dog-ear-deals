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
    expect(within(perStore).getByText("Audible library")).toBeTruthy();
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

  it("says ownership is unknown for Chirp without a sign-in", async () => {
    renderScreen(<LibraryScreen />, sampleEngine(), "/library?store=chirp");
    expect((await screen.findAllByText("Ownership unknown")).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/We can't see what you already own on Chirp/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Sign in to Chirp" }).getAttribute("href")).toBe("/settings/stores");
  });

  it("offers Sync now for a store that was never synced", async () => {
    const syncNow = vi.fn(async () => ({ ok: true as const, jobId: "j" }));
    const { engine } = libraryFake({
      summary: [{ retailer: "kindle", tracked: true, count: 0, sync: sync("kindle", null) }],
      readiness: [{ retailer: "kindle", provider: "amazon", tracked: true, status: "ready" }],
      syncNow,
    });
    renderScreen(<LibraryScreen />, engine, "/library?store=kindle");
    expect(await screen.findByText("Not synced yet")).toBeTruthy();
    expect(screen.getAllByText("Never synced").length).toBeGreaterThan(0);
    expect(await screen.findByText("Not synced yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sync now: Kindle library" }));
    await waitFor(() => expect(syncNow).toHaveBeenCalled());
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

  it("searches from the URL and clears the search", async () => {
    renderScreen(<LibraryScreen />, sampleEngine(), "/library?q=zzzzzz");
    expect(await screen.findByText("No books match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all books" }));
    await waitFor(() => expect(loc.search).toBe(""));
  });
});
