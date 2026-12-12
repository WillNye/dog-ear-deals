import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useEffect, type ReactNode } from "react";
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineApi, EngineEvent, EngineListener, EngineStatus, JobSnapshot } from "../../engine/api";
import { engineError } from "../engine/errors";
import { EngineProvider, useEngine } from "../engine/provider";
import { createSampleEngine } from "../engine/sample";
import { START_TIMEOUT_MS } from "../engine/start";
import { AppShell, BareShell } from "./AppShell";
import { RunStatusContext } from "./RunStatusContext";

// A run-status provider with a status of its own, to see where the header pill reads from.
vi.mock("../screens/runs/RunStatusProvider", () => ({
  RunStatusProvider: ({ children }: { children: ReactNode }) => (
    <RunStatusContext.Provider value={{ status: { kind: "paused", label: "Paused by test" } }}>{children}</RunStatusContext.Provider>
  ),
}));

const STATUS: EngineStatus = {
  ready: true, driver: "memory", schemaVersion: 1, proxyDisabled: false, job: null, error: null,
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** An engine whose init the test controls; records the order of calls. */
function fakeEngine(init: () => Promise<EngineStatus>) {
  const calls: string[] = [];
  const engine = {
    init: vi.fn((o: { getTurnstileToken: () => Promise<string> }) => {
      calls.push("init");
      expect(typeof o.getTurnstileToken).toBe("function");
      return init();
    }),
    getSettings: vi.fn(async () => {
      calls.push("getSettings");
      return {};
    }),
    subscribe: async () => 1,
    unsubscribe: async () => {},
  };
  return { engine: engine as unknown as EngineApi, calls, raw: engine };
}

let nav: NavigateFunction | null = null;
function Screen({ name }: { name: string }) {
  const engine = useEngine();
  const navigate = useNavigate();
  useEffect(() => {
    nav = navigate;
    void engine.getSettings();
  }, [engine, navigate]);
  return <h1>{name}</h1>;
}

function renderShell(engine: EngineApi, url = "/deals", strict = false) {
  const tree = (
    <MemoryRouter initialEntries={[url]}>
      <EngineProvider engine={engine}>
        <Routes>
          <Route element={<BareShell />}>
            <Route path="/setup" element={<Screen name="Setup" />} />
          </Route>
          <Route element={<AppShell />}>
            <Route path="/deals" element={<Screen name="Deals" />} />
          </Route>
        </Routes>
      </EngineProvider>
    </MemoryRouter>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

afterEach(() => {
  vi.useRealTimers();
  nav = null;
});

describe("engine start", () => {
  it("starts the engine once before any screen asks it for data, keeping the shell's navigation", async () => {
    const d = deferred<EngineStatus>();
    const { engine, calls, raw } = fakeEngine(() => d.promise);
    renderShell(engine, "/deals", true);
    expect(screen.getAllByRole("navigation", { name: "Main" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Deals" })).toBeNull();
    await act(async () => {});
    expect(calls).toEqual(["init"]);

    await act(async () => d.resolve(STATUS));
    expect(await screen.findByRole("heading", { name: "Deals" })).toBeTruthy();
    expect(calls[0]).toBe("init");
    expect(calls.slice(1).every((c) => c === "getSettings")).toBe(true);

    // Moving between the setup frame and the app frame does not start it again, nor flash the splash.
    act(() => nav!("/setup"));
    expect(screen.getByRole("heading", { name: "Setup" })).toBeTruthy();
    act(() => nav!("/deals"));
    expect(screen.getByRole("heading", { name: "Deals" })).toBeTruthy();
    expect(raw.init).toHaveBeenCalledTimes(1);
  });

  it("shows the loading skeleton only when starting takes a moment", async () => {
    vi.useFakeTimers();
    const d = deferred<EngineStatus>();
    const { engine } = fakeEngine(() => d.promise);
    renderShell(engine, "/setup");
    expect(screen.queryByRole("status", { name: "Opening your books" })).toBeNull();
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByRole("status", { name: "Opening your books" })).toBeTruthy();
    await act(async () => d.resolve(STATUS));
    expect(screen.getByRole("heading", { name: "Setup" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Opening your books" })).toBeNull();
  });

  it.each([
    ["reports a fatal error", () => Promise.resolve({ ...STATUS, ready: false, error: "db_open_failed" })],
    ["rejects", () => Promise.reject(new Error("boom"))],
  ])("shows the error card with Reload when init %s", async (_, init) => {
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, reload } });
    try {
      const { engine, calls } = fakeEngine(init);
      renderShell(engine);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Dog-Ear Deals couldn’t start.");
      expect(screen.queryByRole("heading", { name: "Deals" })).toBeNull();
      expect(calls).toEqual(["init"]);
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it.each([
    ["open_elsewhere", "Dog-Ear Deals is open in another tab.", "Close it or switch to it, then reload this one."],
    ["newer_schema", "This page is out of date.", "newer version of Dog-Ear Deals"],
    ["db_open_failed", "Dog-Ear Deals couldn’t start.", "We couldn’t open your saved books. Reload the page to try again."],
  ])("says why it couldn't start when init reports %s, with Reload", async (error, title, body) => {
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, reload } });
    try {
      const { engine } = fakeEngine(() => Promise.resolve({ ...STATUS, ready: false, error }));
      renderShell(engine);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(title);
      expect(alert.textContent).toContain(body);
      expect(alert.textContent).not.toContain("Private browsing");
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it("words a worker that never loaded (init rejects with worker_failed) as its own card", async () => {
    const { engine } = fakeEngine(() => Promise.reject(engineError("worker_failed")));
    renderShell(engine);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Dog-Ear Deals couldn’t start.");
    expect(alert.textContent).toContain("Reload to try again.");
    expect(alert.textContent).not.toContain("Your books are safe");
  });

  it("shows Reload when starting takes too long, and still opens the app if the start finishes late", async () => {
    vi.useFakeTimers();
    const d = deferred<EngineStatus>();
    const { engine } = fakeEngine(() => d.promise);
    renderShell(engine);
    await act(async () => {});
    act(() => vi.advanceTimersByTime(START_TIMEOUT_MS - 1));
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("alert").textContent).toContain("Dog-Ear Deals couldn’t start.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    await act(async () => d.resolve(STATUS));
    expect(screen.getByRole("heading", { name: "Deals" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the app frame mounted when the start finishes", async () => {
    const d = deferred<EngineStatus>();
    const { engine } = fakeEngine(() => d.promise);
    renderShell(engine);
    const nav = screen.getAllByRole("navigation", { name: "Main" })[0];
    const main = document.getElementById("main");
    // The header pill reads the run-status provider even while the engine starts.
    expect(screen.getByText("Paused by test")).toBeTruthy();
    await act(async () => d.resolve(STATUS));
    await screen.findByRole("heading", { name: "Deals" });
    expect(screen.getAllByRole("navigation", { name: "Main" })[0]).toBe(nav);
    expect(document.getElementById("main")).toBe(main);
  });

  it("resumes a Kobo pairing code left waiting before a reload", async () => {
    // The first session: a code is waiting.
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as unknown as Storage;
    const first = createSampleEngine({ storage, preset: "fresh", speed: 50 });
    await first.init({ getTurnstileToken: async () => "t" });
    await first.koboBegin();
    first.sample.dispose();

    // After the reload: the shell starts the engine, which picks the poll up again.
    const second = createSampleEngine({ storage, preset: "fresh", speed: 50 });
    const init = vi.spyOn(second, "init");
    renderShell(second, "/setup");
    await screen.findByRole("heading", { name: "Setup" });
    expect(init).toHaveBeenCalledTimes(1);
    // The resumed poll hears back from Kobo (the sample pairs after 8 s, here 160 ms); without init it never would.
    await waitFor(
      async () => {
        const kobo = (await second.listConnections()).find((c) => c.provider === "kobo");
        expect(kobo?.state).toBe("connected");
      },
      { timeout: 2000 },
    );
    second.sample.dispose();
  });
});

/** An engine that has started, with events the test can send. */
function liveEngine() {
  const listeners = new Map<number, EngineListener>();
  let n = 0;
  const raw = {
    init: vi.fn(async () => STATUS),
    status: vi.fn(async () => STATUS),
    getSettings: vi.fn(async () => ({})),
    setVisible: vi.fn(async () => {}),
    subscribe: vi.fn(async (l: EngineListener) => {
      listeners.set(++n, l);
      return n;
    }),
    unsubscribe: vi.fn(async (id: number) => void listeners.delete(id)),
  };
  const emit = (e: EngineEvent) => listeners.forEach((l) => l(e));
  return { engine: raw as unknown as EngineApi, raw, emit };
}

const job = (status: JobSnapshot["status"]): JobSnapshot => ({
  id: "j1", kind: "check", runId: 1, startedAt: Date.now(), status, retailers: [], warnings: [], dealsFound: 0, summary: null,
});

describe("while the engine runs", () => {
  it.each([["/setup", "Setup"], ["/deals", "Deals"]])(
    "on %s: forwards visibility from the start, keeps the screen awake and warns before closing during a check",
    async (url, name) => {
      const release = vi.fn(async () => {});
      const request = vi.fn(async () => ({ release }));
      Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
      try {
        const { engine, raw, emit } = liveEngine();
        renderShell(engine, url);
        await screen.findByRole("heading", { name });
        // Said once at start, not only on a change (a tab opened in the background starts hidden).
        await waitFor(() => expect(raw.setVisible).toHaveBeenCalledWith(true));
        act(() => document.dispatchEvent(new Event("visibilitychange")));
        await waitFor(() => expect(raw.setVisible).toHaveBeenCalledTimes(2));

        const idle = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(idle);
        expect(idle.defaultPrevented).toBe(false);

        act(() => emit({ type: "job", job: job("running") }));
        await waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
        const busy = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(busy);
        expect(busy.defaultPrevented).toBe(true);

        act(() => emit({ type: "job", job: job("succeeded") }));
        await waitFor(() => expect(release).toHaveBeenCalled());
        const after = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);
      } finally {
        Reflect.deleteProperty(navigator, "wakeLock");
      }
    },
  );

  it("shows the couldn't-start card when the engine reports a fatal error after starting", async () => {
    const { engine, emit } = liveEngine();
    renderShell(engine, "/deals");
    await screen.findByRole("heading", { name: "Deals" });
    act(() => emit({ type: "fatal", message: "db_lost" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Dog-Ear Deals couldn’t start.");
    expect(screen.queryByRole("heading", { name: "Deals" })).toBeNull();
    act(() => nav!("/setup"));
    expect(screen.getByRole("alert").textContent).toContain("Dog-Ear Deals couldn’t start.");
  });
});
