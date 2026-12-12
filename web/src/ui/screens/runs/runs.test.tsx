import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { DealCard, EngineApi, Run, RunGate } from "../../../engine/api";
import { ToastProvider } from "../../components";
import { EngineProvider } from "../../engine/provider";
import { HeaderRunPill } from "../../shell/HeaderRunPill";
import { RunStatusProvider, RunsScreen } from ".";
import { fakeRunEngine, snap } from "./testEngine";

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

/**
 * Renders under the run status provider and waits until it is listening to the engine (after the engine start). The
 * start itself listens too (for a fatal error), so the run feed is the second listener.
 */
async function renderLive(engine: EngineApi, listeners: Map<number, unknown>, children = <HeaderRunPill />) {
  const r = renderWith(engine, children);
  await waitFor(() => expect(listeners.size).toBeGreaterThan(1));
  return r;
}

function renderWith(engine: EngineApi, children = <HeaderRunPill />) {
  return render(
    <MemoryRouter>
      <EngineProvider engine={engine}>
        <ToastProvider>
          <RunStatusProvider>{children}</RunStatusProvider>
        </ToastProvider>
      </EngineProvider>
    </MemoryRouter>,
  );
}

const gate = (over: Partial<RunGate>): RunGate => ({ state: "ready", nextCheckAt: null, lastSucceededAt: null, retailers: [], ...over });

describe("RunStatusProvider and the run panel", () => {
  it("shows the cooldown on the pill and in the panel", async () => {
    const at = Date.now() + (3 * 60 + 12) * 60_000 + 20_000;
    const { engine } = fakeRunEngine({ getRunGate: vi.fn(async () => gate({ state: "cooldown", nextCheckAt: at })) });
    renderWith(engine);
    const pill = await screen.findByRole("button", { name: /Next check in 3h 1[23]m/ });
    fireEvent.click(pill);
    expect(await screen.findByRole("dialog", { name: /Next check available in\s3h\s1[23]m/ })).toBeTruthy();
  });

  it("offers Connect for a store that needs a sign-in, and skips it this time without asking", async () => {
    const { engine } = fakeRunEngine({
      getRunGate: vi.fn(async () =>
        gate({
          retailers: [
            { retailer: "kobo_ebook", provider: "kobo", tracked: true, status: "expired" },
            { retailer: "kobo_audiobook", provider: "kobo", tracked: true, status: "expired" },
            { retailer: "audible", provider: "amazon", tracked: true, status: "ready" },
          ],
        }),
      ),
    });
    renderWith(engine);
    fireEvent.click(await screen.findByRole("button", { name: "Ready to check" }));
    const dialog = await screen.findByRole("dialog", { name: "Check for deals" });
    expect(within(dialog).getByText("Kobo needs signing in")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Connect" })).toBeTruthy();
    // Every start skips it anyway, so there is no Skip (or Undo) to tap.
    expect(within(dialog).queryByRole("button", { name: "Skip this time" })).toBeNull();
    const start = within(dialog).getAllByRole("button", { name: "Check for deals" }).at(-1)!;
    fireEvent.click(start);
    await waitFor(() => expect(engine.startCheck).toHaveBeenCalledWith({ skip: ["kobo_ebook", "kobo_audiobook"] }));
  });

  it("never starts with a store left needing a connection: one not skipped by hand is skipped anyway", async () => {
    const { engine } = fakeRunEngine({
      getRunGate: vi.fn(async () =>
        gate({
          retailers: [
            { retailer: "librofm", provider: "librofm", tracked: true, status: "not_connected" },
            { retailer: "audible", provider: "amazon", tracked: true, status: "ready" },
          ],
        }),
      ),
    });
    renderWith(engine);
    fireEvent.click(await screen.findByRole("button", { name: "Ready to check" }));
    const dialog = await screen.findByRole("dialog", { name: "Check for deals" });
    expect(within(dialog).getByText("Libro.fm isn’t connected")).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Check for deals" }).at(-1)!);
    await waitFor(() => expect(engine.startCheck).toHaveBeenCalledWith({ skip: ["librofm"] }));
  });

  it("streams progress per store, counts deals that arrive before their snapshot, and cancels", async () => {
    const { engine, emit, listeners } = fakeRunEngine();
    await renderLive(engine, listeners);
    act(() => emit({ type: "job", job: snap() }));
    const pill = await screen.findByRole("button", { name: "Checking… 1 of 4 retailers" });
    fireEvent.click(pill);
    const dialog = await screen.findByRole("dialog", { name: "Checking for deals" });
    expect(within(dialog).getByText("2 deals so far")).toBeTruthy();
    // A deal event before the snapshot that counts it still moves the headline.
    act(() => {
      for (const t of ["A", "B", "C"]) emit({ type: "deal", jobId: "j1", deal: { title: t, authors: "X", format: "ebook" } as DealCard });
    });
    expect(within(dialog).getByText("3 deals so far")).toBeTruthy();
    expect(within(dialog).getByText(/3 new/)).toBeTruthy();
    const rows = within(dialog).getByRole("list", { name: "Retailers" });
    expect(within(rows).getByText("Kindle is busy, so we're going slower to avoid errors.")).toBeTruthy();
    expect(rows.textContent).toContain("Prices · 84 of 142 books");
    expect(rows.textContent).toContain("Library · 1,240 books so far…");
    expect(rows.textContent).toContain("Starts after Kobo eBooks");
    expect(within(dialog).getByText(/Keep this screen open\./)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel check" }));
    expect(engine.cancelJob).toHaveBeenCalled();
    act(() => emit({ type: "job", job: snap({ status: "cancelling" }) }));
    expect((within(dialog).getByRole("button", { name: "Cancelling…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps one dialog open from idle to live, and announces the start, stores and finish", async () => {
    const { engine, emit, listeners } = fakeRunEngine();
    await renderLive(engine, listeners);
    fireEvent.click(screen.getByRole("button", { name: "Ready to check" }));
    const idle = await screen.findByRole("dialog", { name: "Check for deals" });
    const start = within(idle).getAllByRole("button", { name: "Check for deals" }).at(-1)!;
    fireEvent.click(start);
    await waitFor(() => expect(engine.startCheck).toHaveBeenCalled());
    const first = snap({ retailers: snap().retailers.map((r) => ({ ...r, phase: "prices" as const, done: 1, total: 9 })) });
    act(() => emit({ type: "job", job: first }));
    // The same dialog element, now titled for the live check: no remount, no replayed animation.
    expect(screen.getByRole("dialog", { name: "Checking for deals" })).toBe(idle);
    const live = within(idle).getByRole("status");
    expect(live.textContent).toBe("Checking for deals.");
    act(() => emit({ type: "job", job: snap({ retailers: first.retailers.map((r, i) => (i === 0 ? { ...r, phase: "done" as const, deals: 2 } : r)) }) }));
    expect(live.textContent).toBe("Audible done · 2 deals. 1 of 4 retailers done.");
    act(() =>
      emit({
        type: "job",
        job: snap({ status: "succeeded", dealsFound: 3, retailers: first.retailers.map((r) => ({ ...r, phase: "done" as const })) }),
      }),
    );
    // The panel is open, so no toast: the live region says it.
    expect(live.textContent).toBe("Check finished · 3 deals.");
    expect(screen.getByRole("dialog", { name: "Check finished" })).toBe(idle);
  });

  it("says when checks are paused", async () => {
    const { engine, emit, listeners } = fakeRunEngine();
    await renderLive(engine, listeners);
    act(() => emit({ type: "proxy", disabled: true }));
    expect(screen.getAllByRole("status").map((r) => r.textContent)).toContain("Checks are paused for the rest of the month. Your deals are still here.");
  });

  it("shows a resumed run", async () => {
    const { engine } = fakeRunEngine({
      status: vi.fn(async () => ({ ready: true, driver: "memory" as const, schemaVersion: 1, proxyDisabled: false, job: snap({ status: "resuming" }), error: null })),
    });
    renderWith(engine);
    fireEvent.click(await screen.findByRole("button", { name: /Checking/ }));
    const dialog = await screen.findByRole("dialog", { name: "Picking up where we left off" });
    expect(within(dialog).getByText(/carried on from where it stopped/)).toBeTruthy();
  });

  it("shows the finished result with warnings, then the idle panel once closed", async () => {
    const { engine, emit, listeners } = fakeRunEngine();
    await renderLive(engine, listeners);
    act(() => emit({ type: "job", job: snap() }));
    act(() =>
      emit({
        type: "job",
        job: snap({
          status: "succeeded",
          dealsFound: 7,
          warnings: [{ code: "expired", message: "Sign-in expired, so Kobo was skipped.", retailer: "kobo_ebook", at: 0 }],
          summary: { retailers: {}, warnings: [], durationMs: 252_000, proxyCalls: 286, dealsFound: 7, tbrCount: 252 },
        }),
      }),
    );
    // A toast says so while the panel is closed.
    expect(await screen.findByText("Check finished · 7 deals")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ready to check" }));
    const dialog = await screen.findByRole("dialog", { name: "Check finished, with warnings" });
    expect(within(dialog).getByText("7 deals found")).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "Reconnect Kobo" }).getAttribute("href")).toBe("/settings/stores?connect=kobo");
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Ready to check" }));
    expect(await screen.findByRole("dialog", { name: "Check for deals" })).toBeTruthy();
  });

  it("asks the engine nothing until it has started", async () => {
    let started: () => void = () => {};
    const init = vi.fn(() => new Promise((r) => (started = () => r({ ready: true, driver: "memory", schemaVersion: 1, proxyDisabled: false, job: null, error: null }))));
    const { engine, listeners } = fakeRunEngine({ init } as Partial<EngineApi>);
    renderWith(engine);
    expect(screen.getByText("Ready to check")).toBeTruthy();
    await act(async () => {});
    expect(init).toHaveBeenCalledTimes(1);
    expect(engine.status).not.toHaveBeenCalled();
    expect(engine.getRunGate).not.toHaveBeenCalled();
    // Only the start itself listens before init (for a fatal error), which the contract allows.
    expect(engine.subscribe).toHaveBeenCalledTimes(1);
    await act(async () => started());
    // Then the run feed listens too (and the shared region store, for dates).
    await waitFor(() => expect(listeners.size).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(engine.status).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Ready to check" })).toBeTruthy();
  });

  it.each(["open_elsewhere", "db_open_failed"])("shows no pill when the engine couldn't start (%s)", async (error) => {
    const init = vi.fn(async () => ({ ready: false, driver: "memory", schemaVersion: 1, proxyDisabled: false, job: null, error }));
    const { engine } = fakeRunEngine({ init } as Partial<EngineApi>);
    renderWith(engine);
    await waitFor(() => expect(init).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Ready to check")).toBeNull());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says a finished check over no books plainly, and offers Add a list", async () => {
    const { engine, emit, listeners } = fakeRunEngine();
    await renderLive(engine, listeners, <><HeaderRunPill /><Where /></>);
    act(() => emit({ type: "job", job: snap() }));
    fireEvent.click(await screen.findByRole("button", { name: /^Checking/ }));
    const chirp = { status: "ok" as const, skipReason: null, library: null, wishlist: { count: 0, reused: false }, priced: 0, unknown: 0,
      skipped: 0, deals: 0, proxyCalls: 2, error: null };
    act(() => emit({ type: "job", job: snap({ status: "succeeded", dealsFound: 0,
      summary: { retailers: { chirp }, warnings: [], durationMs: 2_000, proxyCalls: 2, dealsFound: 0, tbrCount: 0 } }) }));
    const dialog = await screen.findByRole("dialog", { name: "No books to check yet" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add a list" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/settings/lists?add=1"));
  });

  it.each([
    ["no_books", "Add a list", "/settings/lists?add=1"],
    ["no_store", "Choose stores", "/settings/stores"],
  ] as const)("says why there's nothing to check in the idle panel (%s)", async (why, primary, to) => {
    const { engine } = fakeRunEngine({ getRunGate: vi.fn(async () => gate({ state: "nothing_to_check", nothingToCheck: why })) });
    renderWith(engine, <><HeaderRunPill /><Where /></>);
    fireEvent.click(await screen.findByRole("button", { name: "Ready to check" }));
    const dialog = await screen.findByRole("dialog", { name: "Nothing to check yet" });
    expect(within(dialog).getAllByRole("button").filter((b) => b.textContent === "Add a list" || b.textContent === "Choose stores")
      .map((b) => b.textContent)).toEqual([primary]);
    fireEvent.click(within(dialog).getByRole("button", { name: primary }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe(to));
  });

  it("offers Retry for a store that didn't answer, in the Deals banner's words", async () => {
    const { engine, emit, listeners } = fakeRunEngine();
    await renderLive(engine, listeners);
    act(() => emit({ type: "job", job: snap() }));
    fireEvent.click(await screen.findByRole("button", { name: /^Checking/ }));
    const retailers = snap().retailers.map((r) => ({ ...r, phase: r.retailer === "kobo_ebook" ? ("failed" as const) : ("done" as const) }));
    act(() => emit({ type: "job", job: snap({ status: "succeeded", retailers }) }));
    const dialog = await screen.findByRole("dialog", { name: "Check finished" });
    expect(within(dialog).getByText(/didn’t answer this time\./)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /^Retry / }));
    await waitFor(() => expect(engine.startCheck).toHaveBeenCalledWith({ skip: ["audible", "kindle", "kobo_audiobook"] }));
  });

  it("shows Closed for the month when checks are paused", async () => {
    const { engine, emit, listeners } = fakeRunEngine({ getRunGate: vi.fn(async () => gate({ state: "paused", lastSucceededAt: Date.now() - 60_000 })) });
    await renderLive(engine, listeners);
    act(() => emit({ type: "proxy", disabled: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Checks paused" }));
    const dialog = await screen.findByRole("dialog", { name: "Closed for the month" });
    expect(within(dialog).getByText("Checks are paused for the rest of the month to keep this free.")).toBeTruthy();
    expect(within(dialog).getByText("Your deals are still here.")).toBeTruthy();
    expect(await within(dialog).findByText("8 active")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "See my deals" })).toBeTruthy();
  });
});

const run = (over: Partial<Omit<Run, "resume">>): Omit<Run, "resume"> => ({
  id: 1,
  startedAt: Date.now() - 3_600_000,
  updatedAt: Date.now(),
  finishedAt: Date.now() - 3_348_000,
  status: "succeeded",
  error: null,
  summary: { retailers: {}, warnings: [], durationMs: 252_000, proxyCalls: 286, dealsFound: 7, tbrCount: 252 },
  ...over,
});

describe("Runs page", () => {
  it("lists past checks with their summary and warnings", async () => {
    const items = [
      run({
        id: 3,
        summary: {
          retailers: {},
          warnings: [{ code: "kindle_busy", message: "Kindle was busy; 18 books not checked", retailer: "kindle", at: 0 }],
          durationMs: 252_000,
          proxyCalls: 286,
          dealsFound: 7,
          tbrCount: 252,
        },
      }),
      run({ id: 2, status: "cancelled", summary: null }),
      run({ id: 1, status: "failed", error: "Couldn't reach the relay", summary: null }),
      run({ id: 0, status: "failed", error: "TypeError: proxy token rejected (403)", summary: null }),
    ];
    const { engine } = fakeRunEngine({ runs: vi.fn(async () => ({ items, total: 4, offset: 0 })) });
    renderWith(engine, <RunsScreen />);
    expect(await screen.findByRole("heading", { name: "Runs", level: 1 })).toBeTruthy();
    const cards = await screen.findAllByRole("article");
    expect(cards).toHaveLength(4);
    expect(within(cards[0]).getByText("4m 12s")).toBeTruthy();
    expect(within(cards[0]).getByText("7 deals")).toBeTruthy();
    expect(within(cards[0]).getByText("286")).toBeTruthy();
    expect(within(cards[0]).getByText("Kindle was busy; 18 books not checked")).toBeTruthy();
    const toggle = within(cards[0]).getByRole("button", { name: "Hide warnings" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(cards[1]).getByText("You cancelled it")).toBeTruthy();
    // Raw engine errors never show: connection trouble gets one sentence, anything technical a plain one.
    expect(within(cards[2]).getByText("We couldn’t reach the stores. Check your connection, then try again.")).toBeTruthy();
    expect(cards[3].textContent).not.toMatch(/proxy|token|TypeError|403/);
    expect(within(cards[3]).getByText(/It stopped before the end\./)).toBeTruthy();
    expect(within(cards[2]).getByText("Failed")).toBeTruthy();
  });

  it("says a check that had no books to check plainly, but not a failed one", async () => {
    const none = { ...run({}).summary!, tbrCount: 0, dealsFound: 0, proxyCalls: 2 };
    const items = [
      run({ id: 2, summary: none }),
      run({ id: 1, status: "failed", error: "session_invalid", summary: none }),
    ];
    const { engine } = fakeRunEngine({ runs: vi.fn(async () => ({ items, total: 2, offset: 0 })) });
    renderWith(engine, <RunsScreen />);
    const cards = await screen.findAllByRole("article");
    expect(within(cards[0]).getByText("No books to check yet")).toBeTruthy();
    expect(within(cards[0]).queryByText("No warnings")).toBeNull();
    expect(within(cards[1]).queryByText("No books to check yet")).toBeNull();
    expect(within(cards[1]).getByText("Failed")).toBeTruthy();
  });

  it("says a paused run's sentence once: the failed line, not again as a warning", async () => {
    const paused = { code: "paused", message: "Checks are paused for now. Your list is saved.", retailer: null, at: 0 };
    const other = { code: "price_failed", message: "Some Kobo prices couldn't be checked", retailer: "kobo_ebook" as const, at: 0 };
    const items = [
      run({ id: 2, status: "failed", error: "disabled", summary: { ...run({}).summary!, warnings: [paused] } }),
      run({ id: 1, status: "failed", error: "disabled", summary: { ...run({}).summary!, warnings: [paused, other] } }),
    ];
    const { engine } = fakeRunEngine({ runs: vi.fn(async () => ({ items, total: 2, offset: 0 })) });
    renderWith(engine, <RunsScreen />);
    const cards = await screen.findAllByRole("article");
    // Only the paused warning: no warnings section at all.
    expect(within(cards[0]).queryByRole("button", { name: /warning/ })).toBeNull();
    // With another warning: that one is counted and listed, the paused one isn't.
    const toggle = within(cards[1]).getByRole("button", { name: /warning/ });
    expect(toggle.textContent).toContain("Show 1 warning");
    fireEvent.click(toggle);
    expect(within(cards[1]).getByText("Some Kobo prices couldn't be checked")).toBeTruthy();
    for (const card of cards) expect(within(card).getAllByText("Checks are paused for now. Your list is saved.")).toHaveLength(1);
  });

  it("has an empty state", async () => {
    const { engine } = fakeRunEngine();
    renderWith(engine, <RunsScreen />);
    expect(await screen.findByRole("heading", { name: "No checks yet" })).toBeTruthy();
  });

  it("has an error state with Try again", async () => {
    const runs = vi.fn().mockRejectedValueOnce(new Error("db")).mockResolvedValue({ items: [run({})], total: 1, offset: 0 });
    const { engine } = fakeRunEngine({ runs });
    renderWith(engine, <RunsScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("article")).toHaveLength(1);
  });

  it("shows loading skeletons first", () => {
    const { engine } = fakeRunEngine({ runs: vi.fn(() => new Promise<never>(() => {})) });
    renderWith(engine, <RunsScreen />);
    expect(screen.getByRole("status", { name: /Loading your checks/ })).toBeTruthy();
  });
});
