import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, JobSnapshot } from "../../../engine/api";
import { createSampleEngine, type SampleEngine, type SampleEngineOptions } from "./engine";
import { STORAGE_KEY } from "./state";
import { sampleExportFile } from "./world";

const TOKEN = { getTurnstileToken: async () => "token" };
const ALL_DEALS = { mode: "all", sort: "discount", dir: "desc", window: { offset: 0, limit: 100 } } as const;

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  clear() {
    this.m.clear();
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
}

const engines: SampleEngine[] = [];
afterEach(() => {
  while (engines.length) engines.pop()!.sample.dispose();
});

async function make(opts: SampleEngineOptions = {}) {
  const e = createSampleEngine({ storage: null, speed: 200, ...opts });
  engines.push(e);
  const events: EngineEvent[] = [];
  await e.subscribe((ev) => events.push(ev));
  await e.init(TOKEN);
  return { e, events };
}

async function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs = 10_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const jobs = (events: EngineEvent[]) => events.flatMap((e) => (e.type === "job" ? [e.job] : []));
const finished = (events: EngineEvent[]) =>
  jobs(events).find((j) => j.status === "succeeded" || j.status === "failed" || j.status === "cancelled");

describe("runs", () => {
  it("streams job snapshots and deals in order, then a summary", async () => {
    const { e, events } = await make({ preset: "onboarded", cooldown: false });
    const started = await e.startCheck({ skip: [] });
    expect(started.ok).toBe(true);
    const final = await waitFor(() => finished(events));

    const snaps = jobs(events);
    expect(snaps[0].status).toBe("running");
    expect(final.status).toBe("succeeded");
    expect(events.at(-1)?.type).toBe("data");
    const lastJobIndex = events.findLastIndex((ev) => ev.type === "job");
    expect((events[lastJobIndex] as { job: JobSnapshot }).job.status).toBe("succeeded");

    // Each retailer moves forward through the phases, never back.
    const order = ["waiting", "library", "wishlist", "match", "prices", "done"];
    for (const retailer of ["audible", "kindle", "librofm"] as const) {
      const phases = snaps.map((s) => s.retailers.find((r) => r.retailer === retailer)!.phase);
      const idx = phases.map((p) => order.indexOf(p));
      expect(idx.every((v, i) => i === 0 || v >= idx[i - 1])).toBe(true);
      expect(phases.at(-1)).toBe("done");
      expect(phases).toContain("prices");
    }
    // Expired Kobo is skipped with a warning; anonymous Chirp warns about ownership.
    expect(final.retailers.find((r) => r.retailer === "kobo_ebook")?.phase).toBe("skipped");
    expect(final.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["expired", "chirp_anonymous"]));

    // Deals arrive during the run, never after the final data event, and are counted in the final snapshot.
    const dealIdx = events.flatMap((ev, i) => (ev.type === "deal" ? [i] : []));
    expect(dealIdx.length).toBeGreaterThan(0);
    expect(Math.max(...dealIdx)).toBeLessThan(events.length - 1);
    expect(final.summary?.dealsFound).toBe(final.dealsFound);
    expect(final.dealsFound).toBeGreaterThanOrEqual(dealIdx.length);

    const runs = await e.runs({ offset: 0, limit: 10 });
    expect(runs.total).toBe(3);
    expect(runs.items[0]).toMatchObject({ id: 3, status: "succeeded" });
    expect(runs.items[0]).not.toHaveProperty("resume");
    const latest = await e.deals({ ...ALL_DEALS, mode: "latest" });
    expect(latest.latestRunId).toBe(3);
  });

  it("emits each tick as the job snapshot, then its deals, then one data event", async () => {
    vi.useFakeTimers();
    try {
      const { e, events } = await make({ preset: "onboarded", cooldown: false, speed: 1 });
      await e.startCheck({ skip: [] });
      let dealsSoFar = 0;
      let sawDealTick = false;
      for (let i = 0; i < 200 && !finished(events); i++) {
        const before = events.length;
        await vi.advanceTimersByTimeAsync(250);
        const batch = events.slice(before);
        const types = batch.map((ev) => ev.type);
        // One tick: exactly one job snapshot first, then deals, then at most one data event last.
        expect(types[0]).toBe("job");
        expect(types.filter((t) => t === "job")).toHaveLength(1);
        const rest = types.slice(1);
        const firstData = rest.indexOf("data");
        expect(rest.filter((t) => t === "data").length).toBeLessThanOrEqual(1);
        if (firstData >= 0) expect(firstData).toBe(rest.length - 1);
        expect(rest.every((t) => t === "deal" || t === "data")).toBe(true);
        // The snapshot already counts the deals that follow it.
        const deals = batch.filter((ev) => ev.type === "deal").length;
        dealsSoFar += deals;
        if (deals) sawDealTick = true;
        expect((batch[0] as { job: JobSnapshot }).job.dealsFound).toBeGreaterThanOrEqual(dealsSoFar);
      }
      expect(finished(events)?.status).toBe("succeeded");
      expect(sawDealTick).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no timers behind and goes quiet after a cancel", async () => {
    vi.useFakeTimers();
    try {
      const { e, events } = await make({ preset: "onboarded", cooldown: false, speed: 1 });
      await e.startCheck({ skip: [] });
      await vi.advanceTimersByTimeAsync(3000);
      await e.cancelJob();
      await vi.advanceTimersByTimeAsync(2000);
      expect(finished(events)?.status).toBe("cancelled");
      expect(vi.getTimerCount()).toBe(0);
      const count = events.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(events).toHaveLength(count);
      expect(await e.getJob()).toMatchObject({ status: "cancelled" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a running check", async () => {
    const { e, events } = await make({ preset: "onboarded", cooldown: false, speed: 50 });
    await e.startCheck({ skip: [] });
    await waitFor(() => jobs(events).length > 5);
    await e.cancelJob();
    expect((await e.getJob())?.status).toBe("cancelling");
    const final = await waitFor(() => finished(events));
    expect(final.status).toBe("cancelled");
    expect(jobs(events).some((j) => j.status === "cancelling")).toBe(true);
    expect((await e.run(final.runId!))?.status).toBe("cancelled");
    expect((await e.getRunGate()).state).toBe("ready");
  });

  it("reports the 8 h cooldown after the last successful check", async () => {
    const now = Date.UTC(2026, 11, 11, 14, 0);
    const { e } = await make({ preset: "onboarded", now: () => now });
    const gate = await e.getRunGate();
    expect(gate.state).toBe("cooldown");
    expect(gate.nextCheckAt! - now).toBe((3 * 60 + 12) * 60_000);
    expect(await e.startCheck({ skip: [] })).toEqual({ ok: false, reason: "cooldown" });
    expect((await e.syncNow()).ok).toBe(true);
  });

  it("simulates the kill switch", async () => {
    const { e, events } = await make({ preset: "onboarded", cooldown: false });
    e.sample.setPaused(true);
    expect(events).toContainEqual({ type: "proxy", disabled: true });
    expect((await e.getRunGate()).state).toBe("paused");
    expect(await e.startCheck({ skip: [] })).toEqual({ ok: false, reason: "paused" });
    expect((await e.status()).proxyDisabled).toBe(true);
    expect((await e.koboBegin()).ok).toBe(false);
  });

  it("can add the 'Kobo didn't answer' warning and a busy Kindle", async () => {
    const { e, events } = await make({ preset: "onboarded", cooldown: false, runOutcome: "warning" });
    e.sample.setConnectionState("kobo", "connected");
    await e.startCheck({ skip: [] });
    const final = await waitFor(() => finished(events));
    expect(final.status).toBe("succeeded");
    expect(final.warnings.find((w) => w.code === "kobo_timeout")?.message).toMatch(/^Kobo didn't answer/);
    expect(final.retailers.find((r) => r.retailer === "kobo_ebook")?.phase).toBe("failed");
    expect(final.retailers.find((r) => r.retailer === "kindle")?.note).toBe("Kindle was busy; 18 books not checked");
    expect(final.summary?.retailers.kindle?.status).toBe("partial");
  });

  it("takes a retry of only the stores that failed during the cooldown, like the real engine", async () => {
    const { e, events } = await make({ preset: "onboarded", cooldown: false, runOutcome: "warning" });
    e.sample.setConnectionState("kobo", "connected");
    await e.startCheck({ skip: [] });
    const first = await waitFor(() => finished(events));
    e.sample.setCooldown(true);
    e.sample.setRunOutcome("ok");
    expect((await e.getRunGate()).state).toBe("cooldown");
    // A whole new check waits for the cooldown; so does a retry that includes a store that answered.
    expect(await e.startCheck({ skip: [] })).toEqual({ ok: false, reason: "cooldown" });
    const failed = first.retailers.filter((r) => r.phase === "failed").map((r) => r.retailer);
    const others = first.retailers.filter((r) => r.phase !== "failed").map((r) => r.retailer);
    expect(await e.startCheck({ skip: others.slice(1) })).toEqual({ ok: false, reason: "cooldown" });
    const retry = await e.startCheck({ skip: others });
    expect(retry.ok).toBe(true);
    const done = await waitFor(() => jobs(events).find((j) => j.id === (retry as { jobId: string }).jobId && j.status === "succeeded"));
    expect(done.retailers.filter((r) => r.phase !== "skipped").map((r) => r.retailer)).toEqual(failed);
  });

  it("can fail a check", async () => {
    const { e, events } = await make({ preset: "onboarded", cooldown: false, runOutcome: "failed" });
    await e.startCheck({ skip: [] });
    const final = await waitFor(() => finished(events));
    expect(final.status).toBe("failed");
    expect((await e.run(final.runId!))?.error).toBe("Couldn't reach the relay");
  });
});

describe("imports", () => {
  it("previews each kind of reading-app export", async () => {
    const { e } = await make();
    for (const [name, kind, toRead] of [
      ["storygraph", "storygraph", 142], ["goodreads", "goodreads", 87], ["hardcover", "hardcover", 20], ["custom", "custom", 12],
    ] as const) {
      const p = await e.previewExport(sampleExportFile(name));
      expect(p).toMatchObject({ ok: true, kind, toReadRows: toRead });
      expect(p.ok && p.sample.length).toBe(5);
    }
    expect(await e.previewExport({ name: "x.csv", text: "Name,Writer\nA,B\n" })).toEqual({
      ok: false, error: "missing_columns", missingColumns: ["Title", "Author"],
    });
  });

  it("always adds a new export on a plain import, even when one of the same kind exists", async () => {
    const { e, events } = await make({ preset: "onboarded" });
    const p = await e.previewExport(sampleExportFile("goodreads-newer"));
    if (!p.ok) throw new Error("preview failed");
    expect(p.sameKind.map((x) => x.displayName)).toEqual(["Goodreads", "Goodreads · book club"]);
    expect(p.suggestedName).toBe("Goodreads · 3");
    const r = await e.commitExport(p.previewId, { mode: "new" });
    expect(r).toMatchObject({ ok: true, diff: null, export: { id: 4, displayName: "Goodreads · 3", toReadRows: 92 } });
    expect(await e.listExports()).toHaveLength(4);
    expect(events).toContainEqual({ type: "data", topics: ["exports", "wishlist", "tbr"] });

    // keepBoth (still in the contract) behaves the same; the preview is single-use.
    const p2 = await e.previewExport(sampleExportFile("goodreads-book-club"));
    if (!p2.ok) throw new Error("preview failed");
    expect(await e.commitExport(p2.previewId, { mode: "keepBoth" })).toMatchObject({ ok: true, export: { id: 5 } });
    expect(await e.commitExport(p2.previewId, { mode: "new" })).toEqual({ ok: false, error: "preview_expired" });
  });

  it("still accepts the contract's replace choice, swapping only that export's books", async () => {
    const { e } = await make({ preset: "onboarded" });
    const p = await e.previewExport(sampleExportFile("goodreads-newer"));
    if (!p.ok) throw new Error("preview failed");
    const r = await e.commitExport(p.previewId, { mode: "replace", exportId: 2 });
    expect(r).toMatchObject({
      ok: true, export: { id: 2, displayName: "Goodreads", toReadRows: 92 },
      diff: { added: 8, removedAsRead: 2, removedOther: 1, unchanged: 84 },
    });
    expect(await e.listExports()).toHaveLength(3);
    const p2 = await e.previewExport(sampleExportFile("goodreads"));
    expect(await e.commitExport(p2.ok ? p2.previewId : "", { mode: "replace", exportId: 99 })).toEqual({ ok: false, error: "not_found" });
  });

  it("updates an export with a newer file and returns the diff", async () => {
    const { e } = await make({ preset: "onboarded" });
    const sg = (await e.listExports()).find((x) => x.kind === "storygraph")!;
    const r = await e.updateExport(sg.id, sampleExportFile("storygraph-newer"));
    expect(r).toMatchObject({
      ok: true, export: { id: sg.id, displayName: "StoryGraph", toReadRows: 149, filename: "storygraph_export_2026-12-11.csv" },
      diff: { added: 12, removedAsRead: 5, removedOther: 0, unchanged: 137 },
    });
    // Of the five marked read, one stays through Goodreads; The Quiet Orchard leaves (only its owned Audible format is left).
    expect(r.ok && r.totals.tbr).toBe(252 + 12 - 4);
    expect(await e.updateExport(sg.id, sampleExportFile("goodreads"))).toEqual({ ok: false, error: "kind_mismatch" });
    expect(await e.updateExport(sg.id, { name: "x.csv", text: "" })).toEqual({ ok: false, error: "empty" });
  });

  it("previews and removes an export", async () => {
    const { e } = await make({ preset: "onboarded" });
    expect(await e.previewRemoveExport(2)).toEqual({ exportId: 2, leaveTbr: 75, stayViaOtherList: 12 });
    expect(await e.removeExport(2)).toMatchObject({ tbr: 252 - 75 });
    expect((await e.listExports()).map((x) => x.id)).toEqual([3, 1]);
  });

  it("renames an export, reports overlap counts and filters the Wishlist by origin", async () => {
    const { e } = await make({ preset: "onboarded" });
    const views = await e.listExports();
    expect(views.map((v) => [v.displayName, v.toReadRows, v.overlap, v.onTbr])).toEqual([
      ["Goodreads", 87, 12, 87], ["Goodreads · book club", 23, 4, 23], ["StoryGraph", 142, 14, 142],
    ]);
    expect((await e.renameExport(3, "  Book club picks ")).displayName).toBe("Book club picks");
    await expect(e.renameExport(3, "   ")).rejects.toThrow();
    const page = await e.wishlist({ origin: "export:3", sort: "title", dir: "asc", window: { offset: 0, limit: 500 } });
    expect(page.total).toBe(23);
    expect(page.origins.map((o) => o.label)).toContain("Book club picks");
    expect(page.totals).toEqual({ tbr: 252, multiList: 18, muted: 3 });
    const multi = await e.wishlist({ multiList: true, sort: "title", dir: "asc", window: { offset: 0, limit: 500 } });
    expect(multi.total).toBe(18);
  });

  it("expires a preview after 10 minutes", async () => {
    let now = Date.UTC(2026, 11, 11, 12);
    const { e } = await make({ now: () => now });
    const p = await e.previewExport(sampleExportFile("storygraph"));
    now += 11 * 60_000;
    expect(await e.commitExport(p.ok ? p.previewId : "", { mode: "new" })).toEqual({ ok: false, error: "preview_expired" });
  });
});

describe("onboarding and sign-in", () => {
  it("starts a fresh device in onboarding with nothing to check", async () => {
    const { e } = await make();
    const s = await e.getSettings();
    expect(s.onboarding).toMatchObject({ status: "not_started", step: "welcome", sourcesPicked: [] });
    expect(s.trackedRetailers).toEqual([]);
    expect(s.memberships).toEqual({ kindleUnlimited: null, audiblePlus: null, koboPlus: null });
    expect((await e.getRunGate()).state).toBe("nothing_to_check");
    expect((await e.deals(ALL_DEALS)).empty).toBe("no_tbr");
    expect((await e.listConnections()).every((c) => c.state === "disconnected")).toBe(true);
  });

  it("walks through onboarding to a first check that finds deals", async () => {
    const { e, events } = await make();
    await e.updateSettings({ onboarding: { status: "in_progress", step: "sources", sourcesPicked: ["storygraph", "chirp", "librofm"] } });
    expect((await e.getSettings()).onboarding).toMatchObject({ status: "in_progress", step: "sources" });

    const p = await e.previewExport(sampleExportFile("storygraph"));
    const imported = await e.commitExport(p.ok ? p.previewId : "", { mode: "new" });
    expect(imported.ok && imported.totals.tbr).toBe(142);
    expect((await e.deals(ALL_DEALS)).empty).toBe("no_check_yet");

    await e.saveStructuralSettings({ trackedRetailers: ["chirp", "librofm"] });
    await e.updateSettings({ onboarding: { step: "connect" }, memberships: { audiblePlus: false } });
    const ready = (await e.getRunGate()).retailers.filter((r) => r.tracked).map((r) => [r.retailer, r.status]);
    expect(ready).toEqual([["chirp", "anonymous"], ["librofm", "not_connected"]]);

    expect(await e.signInLibro({ username: "reader@example.com", password: "wrong" })).toMatchObject({
      ok: false, error: "bad_credentials", message: "Libro.fm didn't recognise that email and password.",
    });
    const ok = await e.signInLibro({ username: "reader@example.com", password: "hunter2" });
    expect(ok).toMatchObject({ ok: true, connection: { provider: "librofm", state: "connected", label: "reader@example.com" } });
    expect(events).toContainEqual({ type: "signin", provider: "librofm", state: "connected", message: null });

    await e.updateSettings({ onboarding: { step: "first_check" } });
    expect((await e.getRunGate()).state).toBe("ready");
    await e.startCheck({ skip: [] });
    const final = await waitFor(() => finished(events));
    expect(final.status).toBe("succeeded");
    expect(events.some((ev) => ev.type === "deal")).toBe(true);
    const deals = await e.deals(ALL_DEALS);
    expect(deals.total).toBeGreaterThan(0);
    expect(deals.empty).toBeNull();
    expect((await e.librarySummary()).find((l) => l.retailer === "librofm")?.count).toBe(86);

    await e.updateSettings({ onboarding: { status: "finished" } });
    expect((await e.getSettings()).onboarding.status).toBe("finished");
    expect((await e.getRunGate()).state).toBe("cooldown");
  });

  it("can defer onboarding", async () => {
    const { e } = await make();
    await e.updateSettings({ onboarding: { status: "deferred", step: "stores" } });
    expect((await e.getSettings()).onboarding).toMatchObject({ status: "deferred", step: "stores" });
  });

  it("rejects invalid deal criteria", async () => {
    const { e } = await make();
    await expect(e.updateSettings({ criteria: { maxPrice: { amount: 0, currency: "USD" }, minDiscountPct: 30 } })).rejects.toThrow(/^invalid_criteria: .*above \$0\.00/);
    await expect(e.updateSettings({ criteria: { maxPrice: { amount: 800, currency: "USD" }, minDiscountPct: 99 } })).rejects.toThrow(/^invalid_criteria: .*between 5% and 95%/);
  });

  it("signs in to Amazon with the 'Page not found' address", async () => {
    const { e } = await make();
    expect(await e.amazonComplete("anything")).toMatchObject({ ok: false, error: "expired" });
    const { url } = await e.amazonBegin();
    expect(url).toMatch(/^https:\/\/www\.amazon\.com\/ap\/signin\?/);
    expect((await e.listConnections()).find((c) => c.provider === "amazon")?.pending?.kind).toBe("amazon");
    expect(await e.amazonComplete("https://www.amazon.com/")).toMatchObject({ ok: false, error: "wrong_url" });
    const r = await e.amazonComplete("https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANxyz&openid.mode=id_res");
    expect(r).toMatchObject({ ok: true, connection: { provider: "amazon", state: "connected", retailers: ["audible", "kindle"], pending: null } });
  });

  it("connects Kobo with a code after a short wait, and cancels", async () => {
    const { e, events } = await make();
    const begun = await e.koboBegin();
    expect(begun.ok && begun.code).toMatch(/^[A-Z2-9]{6}$/);
    expect((await e.listConnections()).find((c) => c.provider === "kobo")?.pending?.kind).toBe("kobo");
    await waitFor(() => events.some((ev) => ev.type === "signin" && ev.provider === "kobo" && ev.state === "connected"));
    expect((await e.listConnections()).find((c) => c.provider === "kobo")).toMatchObject({ state: "connected", pending: null });

    await e.disconnect("kobo");
    await e.koboBegin();
    await e.cancelSignIn("kobo");
    expect(events.at(-1)).toEqual({ type: "signin", provider: "kobo", state: "cancelled", message: null });
    await new Promise((r) => setTimeout(r, 80));
    expect((await e.listConnections()).find((c) => c.provider === "kobo")?.state).toBe("disconnected");
  });

  it("signs in to Chirp with any email and password except 'wrong'", async () => {
    const { e } = await make();
    expect(await e.signInChirp({ email: "a@b.c", password: "wrong" })).toMatchObject({ ok: false, error: "bad_credentials" });
    expect(await e.signInChirp({ email: "a@b.c", password: "x" })).toMatchObject({ ok: true });
  });
});

describe("persistence", () => {
  it("keeps working when storage refuses writes (quota exceeded)", async () => {
    const full = new MemoryStorage();
    full.setItem = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    const { e, events } = await make({ storage: full, preset: "onboarded", cooldown: false });
    const p = await e.previewExport(sampleExportFile("hardcover"));
    expect(await e.commitExport(p.ok ? p.previewId : "", { mode: "new" })).toMatchObject({ ok: true });
    await e.setMuted({ title: "Paper Moons", authors: "Ines Calder" }, false);
    expect((await e.tbrTotals()).muted).toBe(2);
    await e.startCheck({ skip: [] });
    expect((await waitFor(() => finished(events))).status).toBe("succeeded");
    expect((await e.deals(ALL_DEALS)).total).toBeGreaterThan(0);
    expect(full.getItem(STORAGE_KEY)).toBeNull();
  });

  it("falls back to memory when localStorage is blocked", async () => {
    const own = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    try {
      const e = createSampleEngine({ preset: "onboarded", speed: 200 });
      engines.push(e);
      await e.init(TOKEN);
      expect((await e.tbrTotals()).tbr).toBe(252);
      await e.renameExport(1, "Still works");
      expect((await e.listExports()).find((x) => x.id === 1)?.displayName).toBe("Still works");
    } finally {
      if (own) Object.defineProperty(globalThis, "localStorage", own);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });

  it("round-trips state through storage", async () => {
    const storage = new MemoryStorage();
    const { e: a } = await make({ storage });
    await a.updateSettings({ onboarding: { status: "in_progress", step: "import" } });
    const p = await a.previewExport(sampleExportFile("goodreads"));
    await a.commitExport(p.ok ? p.previewId : "", { mode: "new" });
    await a.renameExport(1, "Reading club");
    const first = (await a.wishlist({ sort: "title", dir: "asc", window: { offset: 0, limit: 1 } })).items[0];
    await a.setMuted(first, true);
    expect(storage.getItem(STORAGE_KEY)).toBeTruthy();

    const { e: b } = await make({ storage });
    expect((await b.getSettings()).onboarding).toMatchObject({ status: "in_progress", step: "import" });
    expect((await b.listExports()).map((x) => x.displayName)).toEqual(["Reading club"]);
    expect(await b.tbrTotals()).toEqual({ tbr: 87, multiList: 0, muted: 1 });

    const { e: c } = await make({ storage, reset: true, preset: "fresh" });
    expect(await c.listExports()).toEqual([]);
  });

  it("keeps a fully set-up device within localStorage limits and reloads it identically", async () => {
    const storage = new MemoryStorage();
    const { e: a } = await make({ storage, preset: "onboarded" });
    await a.setMuted({ title: "The Lighthouse Cartographer", authors: "Mara Ellison" }, false); // forces a save
    const raw = storage.getItem(STORAGE_KEY)!;
    expect(raw.length).toBeLessThan(2_000_000);
    const { e: b } = await make({ storage, preset: "fresh" });
    expect(await b.deals(ALL_DEALS)).toEqual(await a.deals(ALL_DEALS));
    expect((await b.listConnections()).map((c) => [c.provider, c.state])).toEqual([
      ["amazon", "connected"], ["chirp", "disconnected"], ["librofm", "connected"], ["kobo", "expired"],
    ]);
  });

  it("backs up, restores without sign-ins, and deletes everything", async () => {
    const { e: a } = await make({ preset: "onboarded" });
    const { filename, blob } = await a.exportBackup();
    expect(filename).toMatch(/^dog-ear-deals-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const file = new File([blob], filename);
    const preview = await a.previewBackup(file);
    expect(preview).toMatchObject({ ok: true, counts: { library_export: 3, owned_book: 1675, run: 2 } });
    expect(await a.previewBackup(new File(["nope"], "x.json"))).toEqual({ ok: false, error: "not_backup" });

    const { e: b } = await make();
    await b.restoreBackup(file);
    expect((await b.tbrTotals()).tbr).toBe(252);
    expect((await b.listConnections()).every((c) => c.state === "disconnected")).toBe(true);

    await b.deleteAllData();
    expect((await b.tbrTotals()).tbr).toBe(0);
    expect((await b.getSettings()).onboarding.status).toBe("not_started");
  });
});

describe("sample data", () => {
  it("matches the mockups' numbers", async () => {
    const { e } = await make({ preset: "onboarded" });
    const all = await e.deals(ALL_DEALS);
    const latest = await e.deals({ ...ALL_DEALS, mode: "latest" });
    expect(all.total).toBe(8);
    expect(latest.total).toBe(4);
    expect(all.items[0]).toMatchObject({ title: "Ninety Days of Rain", format: "ebook" });
    expect((await e.librarySummary()).map((l) => [l.retailer, l.count])).toEqual([
      ["audible", 1240], ["kindle", 312], ["chirp", 0], ["librofm", 86], ["kobo_ebook", 37], ["kobo_audiobook", 0],
    ]);
    const book = await e.book({ title: "The Lighthouse Cartographer", authors: "Mara Ellison" }, { range: "90d" });
    expect(book).toMatchObject({ format: "audiobook", owned: [{ retailer: "kindle", format: "ebook" }] });
    expect(book?.summary.lowestEver?.display.amount).toBe(399);
    expect(book?.history.length).toBe(4);
    const quiet = all.items.find((c) => c.title === "The Quiet Orchard");
    expect(quiet?.best.price).toMatchObject({ converted: true, charged: { currency: "CAD" }, display: { currency: "USD" } });
  });

  it("is deterministic for a seed", async () => {
    const { e: a } = await make({ preset: "onboarded", seed: 7 });
    const { e: b } = await make({ preset: "onboarded", seed: 7 });
    const q = { sort: "title", dir: "asc", window: { offset: 0, limit: 500 } } as const;
    expect((await a.wishlist(q)).items.map((x) => x.title)).toEqual((await b.wishlist(q)).items.map((x) => x.title));
  });
});
