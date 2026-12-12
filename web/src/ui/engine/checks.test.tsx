import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { EngineApi, JobSnapshot, RetailerProgress, RunGate } from "../../engine/api";
import { ToastProvider } from "../components";
import { countdown, gateMessage, retailersDone, runWarning, useStartCheck } from "./checks";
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
    const nothing = gateMessage(gate("nothing_to_check"), 0, add);
    nothing?.action?.onAction();
    expect(add).toHaveBeenCalled();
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

  it("says why instead of starting during the cooldown", async () => {
    const startCheck = vi.fn();
    renderWith({ getRunGate: async () => gate("cooldown", Date.now() + 42 * 60_000), startCheck });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("Next check available in 42m.")).toBeTruthy();
    expect(startCheck).not.toHaveBeenCalled();
  });

  it("says so when the engine can't be asked", async () => {
    renderWith({ getRunGate: async () => Promise.reject(new Error("down")) });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("We couldn’t start a check. Try again in a moment.")).toBeTruthy();
  });
});
