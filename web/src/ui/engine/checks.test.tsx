import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { EngineApi, JobSnapshot, RetailerProgress, RunGate } from "../../engine/api";
import { ToastProvider } from "../components";
import { canRetry, countdown, gateMessage, retailersDone, runWarning, useStartCheck } from "./checks";
import { EngineProvider } from "./provider";

const r = (retailer: RetailerProgress["retailer"], phase: RetailerProgress["phase"]): RetailerProgress => ({
  retailer, phase, done: 0, total: 1, deals: 0, note: null,
});
const job = (over: Partial<JobSnapshot>): JobSnapshot => ({
  id: "j", kind: "check", runId: 1, startedAt: 0, status: "succeeded", warnings: [], dealsFound: 0, summary: null, retailers: [],
  ...over,
});
const gate = (state: RunGate["state"], nextCheckAt: number | null = null): RunGate => ({
  state, nextCheckAt, lastSucceededAt: null, retailers: [],
});

describe("countdown", () => {
  it("rounds up to the minute and never says 0m", () => {
    expect(countdown(3 * 3_600_000 + 12 * 60_000, 0)).toBe("3h 12m");
    expect(countdown(3 * 3_600_000 + 11 * 60_000 + 59_990, 0)).toBe("3h 12m");
    expect(countdown(2 * 3_600_000, 0)).toBe("2h");
    expect(countdown(42 * 60_000, 0)).toBe("42m");
    expect(countdown(10, 0)).toBe("1m");
    expect(countdown(0, 5)).toBe("1m");
  });
});

describe("progress", () => {
  it("counts finished stores out of the stores this check works on", () => {
    const j = job({ status: "running", retailers: [r("audible", "prices"), r("kindle", "failed"), r("kobo_ebook", "skipped"), r("chirp", "done")] });
    expect(retailersDone(j)).toEqual({ done: 2, total: 3, skipped: 1 });
  });
});

describe("gate messages", () => {
  it("explains each reason a check can't start, and says nothing when it can", () => {
    const add = vi.fn();
    expect(gateMessage(gate("ready"), 0, add)).toBeNull();
    expect(gateMessage(gate("cooldown", 3 * 3_600_000 + 12 * 60_000), 0, add)?.message).toBe("Next check available in 3h 12m.");
    expect(gateMessage(gate("cooldown"), 0, add)?.message).toBe("Next check available soon.");
    expect(gateMessage(gate("busy"), 0, add)?.message).toBe("A check is already running.");
    expect(gateMessage(gate("paused"), 0, add)?.message).toBe("Checks are paused for now. Your list is saved.");
    // nothing_to_check says why: no store (choose one), or an empty TBR no wishlist could fill (add a list).
    const noStore = gateMessage({ ...gate("nothing_to_check"), nothingToCheck: "no_store" }, 0, add);
    expect(noStore?.message).toBe("Nothing to check yet. Pick a store to check first.");
    expect(noStore?.action?.label).toBe("Choose stores");
    noStore?.action?.onAction();
    expect(add).toHaveBeenLastCalledWith("/settings/stores");
    const noBooks = gateMessage({ ...gate("nothing_to_check"), nothingToCheck: "no_books" }, 0, add);
    expect(noBooks?.message).toBe("Nothing to check yet. Add your list first.");
    expect(noBooks?.action?.label).toBe("Add a list");
    noBooks?.action?.onAction();
    expect(add).toHaveBeenLastCalledWith("/settings/lists?add=1");
    // A gate without a reason (an older engine) reads as no store.
    expect(gateMessage(gate("nothing_to_check"), 0, add)?.action?.label).toBe("Choose stores");
  });
});

describe("run warning", () => {
  it("names the stores that didn't answer and retries only them", () => {
    const w = runWarning(job({ retailers: [r("kindle", "done"), r("kobo_ebook", "failed"), r("audible", "skipped")] }));
    expect(w).toEqual({
      title: "Kobo didn’t answer this time.",
      body: "1 of 2 retailers checked — deals below are still current. We’ll retry Kobo on the next run.",
      retry: ["kindle", "audible"],
      retryLabel: "Retry Kobo",
    });
  });

  it("says nothing for a running, cancelled or clean check, and has no retry after a failed one", () => {
    expect(runWarning(job({ status: "running", retailers: [r("kobo_ebook", "failed")] }))).toBeNull();
    expect(runWarning(job({ status: "cancelled", retailers: [r("kobo_ebook", "failed")] }))).toBeNull();
    expect(runWarning(job({ retailers: [r("kindle", "done")] }))).toBeNull();
    expect(runWarning(job({ status: "failed" }))?.retry).toBeNull();
  });
});

function At() {
  const l = useLocation();
  return <span data-testid="at">{l.pathname + l.search}</span>;
}

describe("retry", () => {
  it("is offered when the engine may take it: ready, or cooling down (a retry of failed stores)", () => {
    expect(canRetry(gate("ready"))).toBe(true);
    expect(canRetry(gate("cooldown", 1))).toBe(true);
    expect(canRetry(gate("busy"))).toBe(false);
    expect(canRetry(gate("paused"))).toBe(false);
    expect(canRetry(gate("nothing_to_check"))).toBe(false);
    expect(canRetry(null)).toBe(false);
  });
});

describe("useStartCheck", () => {
  function Start({ skip }: { skip?: RetailerProgress["retailer"][] }) {
    const start = useStartCheck();
    return <button onClick={() => void start(skip)}>Start</button>;
  }
  const renderWith = (engine: Partial<EngineApi>, skip?: RetailerProgress["retailer"][]) =>
    render(
      <EngineProvider engine={engine as EngineApi}>
        <MemoryRouter>
          <ToastProvider>
            <Start skip={skip} />
            <At />
          </ToastProvider>
        </MemoryRouter>
      </EngineProvider>,
    );

  it("starts a check when the gate is ready", async () => {
    const startCheck = vi.fn(async () => ({ ok: true as const, jobId: "j" }));
    renderWith({ getRunGate: async () => gate("ready"), startCheck }, ["kindle"]);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(startCheck).toHaveBeenCalledWith({ skip: ["kindle"] }));
  });

  it("asks the engine instead of blocking on the gate, and shows the engine's answer", async () => {
    // A retry of failed stores may be allowed during the cooldown: only the engine knows, so it is always asked.
    const startCheck = vi.fn(async () => ({ ok: false as const, reason: "cooldown" as const }));
    renderWith({ getRunGate: async () => gate("cooldown", Date.now() + 42 * 60_000), startCheck }, ["kindle"]);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Next check available in 42m.")).toBeTruthy();
    expect(startCheck).toHaveBeenCalledWith({ skip: ["kindle"] });
  });

  it("starts during the cooldown when the engine takes the retry", async () => {
    const startCheck = vi.fn(async () => ({ ok: true as const, jobId: "j" }));
    renderWith({ getRunGate: async () => gate("cooldown", Date.now() + 42 * 60_000), startCheck }, ["kindle"]);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(startCheck).toHaveBeenCalledWith({ skip: ["kindle"] }));
    expect(screen.queryByText(/Next check/)).toBeNull();
  });

  it("skips tracked stores that need a connection, says which, and links straight to connecting it", async () => {
    const startCheck = vi.fn(async () => ({ ok: true as const, jobId: "j" }));
    const g: RunGate = {
      ...gate("ready"),
      retailers: [
        { retailer: "audible", provider: "amazon", tracked: true, status: "ready" },
        { retailer: "kobo_ebook", provider: "kobo", tracked: true, status: "not_connected" },
        { retailer: "kobo_audiobook", provider: "kobo", tracked: true, status: "not_connected" },
        { retailer: "librofm", provider: "librofm", tracked: false, status: "not_connected" },
        { retailer: "chirp", provider: "chirp", tracked: true, status: "anonymous" },
      ],
    };
    renderWith({ getRunGate: async () => g, startCheck });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Kobo isn’t connected, so we skipped it.")).toBeTruthy();
    expect(startCheck).toHaveBeenCalledWith({ skip: ["kobo_ebook", "kobo_audiobook"] });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(screen.getByTestId("at").textContent).toBe("/settings/stores?connect=kobo"));
  });

  it("says a store's sign-in expired, and that nothing could be checked when it was the only one", async () => {
    const g: RunGate = { ...gate("ready"), retailers: [{ retailer: "audible", provider: "amazon", tracked: true, status: "expired" }] };
    const startCheck = vi.fn(async () => ({ ok: false as const, reason: "nothing_to_check" as const, nothingToCheck: "no_store" as const }));
    renderWith({ getRunGate: async () => g, startCheck });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Amazon’s sign-in expired, so there’s nothing to check yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy();
  });

  it("sends an empty TBR to adding a list, from the engine's answer", async () => {
    const startCheck = vi.fn(async () => ({ ok: false as const, reason: "nothing_to_check" as const, nothingToCheck: "no_books" as const }));
    const g: RunGate = { ...gate("ready"), retailers: [{ retailer: "chirp", provider: "chirp", tracked: true, status: "anonymous" }] };
    renderWith({ getRunGate: async () => g, startCheck });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Nothing to check yet. Add your list first.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a list" }));
    await waitFor(() => expect(screen.getByTestId("at").textContent).toBe("/settings/lists?add=1"));
  });

  it("leads with Add your list for an empty TBR, even with a tracked store left unconnected", async () => {
    // Connecting Kindle can't add books (it has no wishlist): the way out is a list.
    const startCheck = vi.fn(async () => ({ ok: false as const, reason: "nothing_to_check" as const, nothingToCheck: "no_books" as const }));
    const g: RunGate = { ...gate("ready"), retailers: [
      { retailer: "chirp", provider: "chirp", tracked: true, status: "anonymous" },
      { retailer: "kindle", provider: "amazon", tracked: true, status: "not_connected" },
    ] };
    renderWith({ getRunGate: async () => g, startCheck });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Nothing to check yet. Add your list first.")).toBeTruthy();
    expect(screen.queryByText(/isn’t connected/)).toBeNull();
  });

  it("says so when the engine can't be asked", async () => {
    renderWith({ getRunGate: async () => Promise.reject(new Error("down")) });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("We couldn’t start a check. Try again in a moment.")).toBeTruthy();
  });
});
