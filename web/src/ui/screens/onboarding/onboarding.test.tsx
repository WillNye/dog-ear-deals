import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectionView, DealCard, DealsPage, EngineApi, EngineEvent, JobSnapshot, RunGate, RunSummary, Settings,
} from "../../../engine/api";
import { ToastProvider } from "../../components";
import { EngineProvider, useEngine } from "../../engine/provider";
import { isSampleEngine, type SampleEngine } from "../../engine/sample";
import { HomeRedirect, OnboardingScreen, SetupChecklistCard } from "./index";

// ---- harness ---------------------------------------------------------------------------------------------------------
function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

let sample: SampleEngine | null = null;
function Grab() {
  const e = useEngine();
  useEffect(() => {
    if (isSampleEngine(e)) sample = e;
  }, [e]);
  return null;
}

function renderAt(path: string, { engine, extra }: { engine?: EngineApi; extra?: ReactNode } = {}) {
  return render(
    <EngineProvider engine={engine}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Grab />
          <Routes>
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/setup/*" element={<OnboardingScreen />} />
            <Route path="/deals" element={<h1>Deals page</h1>} />
          </Routes>
          {extra}
          <Where />
        </MemoryRouter>
      </ToastProvider>
    </EngineProvider>,
  );
}
const where = () => screen.getByTestId("where").textContent;
const csv = (name: string, text: string) => new File([text], name, { type: "text/csv" });
const SLOW = { timeout: 5000 };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  sample = null;
});
afterEach(() => {
  sample?.sample.dispose();
  vi.useRealTimers();
});

/** Moves the sample engine's onboarding to `patch` before rendering a step. */
async function prime(patch: (e: SampleEngine) => Promise<unknown>) {
  const view = renderAt("/deals");
  await waitFor(() => expect(sample).not.toBeNull());
  await act(async () => {
    await patch(sample!);
  });
  const engine = sample!;
  view.unmount();
  return engine;
}

// ---- welcome and region --------------------------------------------------------------------------------------------
describe("welcome", () => {
  it("sends a first visit from / to setup, and Let's go saves progress", async () => {
    renderAt("/");
    expect(await screen.findByRole("heading", { level: 1, name: /Deals on your TBR/ })).toBeTruthy();
    expect(where()).toBe("/setup");
    expect(screen.getByText(/Shopping in/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Let’s go/ }));
    await waitFor(() => expect(where()).toBe("/setup/sources"));
    const s = await sample!.getSettings();
    expect(s.onboarding).toMatchObject({ status: "in_progress", step: "sources" });
  });

  it("changes the region from the sheet", async () => {
    renderAt("/setup");
    fireEvent.click(await screen.findByRole("button", { name: /Change region/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: /UK & Ireland/ }));
    await waitFor(() => expect(screen.getByText("United Kingdom", { exact: false })).toBeTruthy());
  });

  it("'Set up later' opens the app and remembers the choice", async () => {
    renderAt("/setup");
    fireEvent.click(await screen.findByRole("button", { name: "Set up later" }));
    await waitFor(() => expect(where()).toBe("/deals"));
    expect((await sample!.getSettings()).onboarding.status).toBe("deferred");
  });
});

// ---- sources and import --------------------------------------------------------------------------------------------
describe("sources", () => {
  it("offers Skip when nothing is picked, and never mentions Libby", async () => {
    renderAt("/setup/sources");
    const skip = await screen.findByRole("button", { name: /Skip for now/ });
    expect(document.body.textContent).not.toMatch(/Libby/);
    expect(screen.getByText(/on-sale books only|only books on sale now/i)).toBeTruthy();
    fireEvent.click(skip);
    await waitFor(() => expect(where()).toBe("/setup/stores"));
  });

  it("counts picks and goes to the first import", async () => {
    renderAt("/setup/sources");
    fireEvent.click(await screen.findByRole("checkbox", { name: /StoryGraph/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Goodreads/ }));
    fireEvent.click(screen.getByRole("button", { name: /Continue · 2 selected/ }));
    await waitFor(() => expect(where()).toBe("/setup/import/storygraph"));
  });
});

const STORYGRAPH = `Title,Authors,Read Status
"Piranesi","Susanna Clarke",to-read
"Circe","Madeline Miller",to-read
"Babel","R. F. Kuang",to-read
"Dune","Frank Herbert",read
`;
const GOODREADS = (titles: string[]) =>
  `Title,Author,Exclusive Shelf\n${titles.map((t) => `"${t}","Some Author",to-read`).join("\n")}\n`;

describe("import", () => {
  async function upload(file: File) {
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
  }

  it("adds a file and reports what was left out", async () => {
    renderAt("/setup/import/storygraph");
    expect(await screen.findByRole("heading", { level: 1, name: /StoryGraph/ })).toBeTruthy();
    await upload(csv("storygraph.csv", STORYGRAPH));
    expect(await screen.findByRole("heading", { level: 1, name: /3 books on your to-read list/ }, SLOW)).toBeTruthy();
    expect(screen.getByText((_, el) => el?.tagName === "P" && /We left out 1 book you’ve already read\./.test(el.textContent ?? ""))).toBeTruthy();
  });

  it("'Add another file' always adds a new card, with no replace prompt", async () => {
    renderAt("/setup/import/goodreads");
    await screen.findByRole("heading", { level: 1, name: /Goodreads/ });
    await upload(csv("goodreads.csv", GOODREADS(["One", "Two"])));
    await screen.findByRole("button", { name: /Add another file/ }, SLOW);
    fireEvent.click(screen.getByRole("button", { name: /Add another file/ }));
    await upload(csv("goodreads-2.csv", GOODREADS(["Three"])));
    await waitFor(async () => expect(await sample!.listExports()).toHaveLength(2), SLOW);
    expect(screen.queryByText(/replace/i)).toBeNull();
    expect(screen.queryByText(/keep both/i)).toBeNull();
    const list = await screen.findByRole("list", { name: /Your lists/ });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });

  it("explains an unrecognised file and an empty one", async () => {
    renderAt("/setup/import/custom");
    await screen.findByRole("heading", { level: 1 });
    await upload(csv("notes.csv", "Name,Writer\nfoo,bar\n"));
    expect(await screen.findByRole("alert", {}, SLOW)).toBeTruthy();
    expect(screen.getByText(/Title/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Choose another file/ })).toBeTruthy();
    await upload(csv("empty.csv", ""));
    await waitFor(() => expect(screen.getByRole("button", { name: /Try another file/ })).toBeTruthy(), SLOW);
  });
});

// ---- stores and memberships ------------------------------------------------------------------------------------------
describe("stores", () => {
  it("blocks Continue until every membership question is answered; nothing is preselected", async () => {
    renderAt("/setup/stores");
    const audible = await screen.findByRole("switch", { name: "Check Audible" });
    fireEvent.click(audible);
    fireEvent.click(screen.getByRole("switch", { name: "Check Kindle" }));
    const blocked = await screen.findByRole("button", { name: /Answer 2 questions to continue/ });
    expect(blocked.getAttribute("aria-disabled")).toBe("true");
    for (const r of screen.getAllByRole("radio")) expect(r.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: /Audible Plus/ })).getByRole("radio", { name: "No" }));
    expect(screen.getByRole("button", { name: /Answer 1 question to continue/ })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: /Kindle Unlimited/ })).getByRole("radio", { name: "Yes" }));
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
    await waitFor(() => expect(where()).toBe("/setup/connect"));
    const s = await sample!.getSettings();
    expect(s.trackedRetailers).toEqual(expect.arrayContaining(["audible", "kindle"]));
    expect(s.memberships).toMatchObject({ audiblePlus: false, kindleUnlimited: true });
  });

  it("Chirp alone skips the connect step", async () => {
    renderAt("/setup/stores");
    fireEvent.click(await screen.findByRole("switch", { name: "Check Chirp" }));
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
    await waitFor(() => expect(where()).toBe("/setup/ready"));
  });
});

// ---- connect ---------------------------------------------------------------------------------------------------------
describe("connect", () => {
  async function track(...retailers: Settings["trackedRetailers"]) {
    await prime((e) => e.saveStructuralSettings({ trackedRetailers: retailers }));
  }

  it("shows Libro.fm's wrong-password message, and never keeps the password", async () => {
    await track("librofm");
    renderAt("/setup/connect?connect=librofm");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Sent once to sign you in. We never keep your password.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "reader@example.com" } });
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in to Libro.fm" }));
    expect(await within(dialog).findByRole("alert", {}, SLOW)).toHaveProperty("textContent", expect.stringMatching(/didn't recognise/));
  });

  it("lets Chirp be used without signing in", async () => {
    await track("chirp");
    renderAt("/setup/connect?connect=chirp");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/can’t see what you already own on Chirp/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Use Chirp without signing in" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("tells Amazon users when the pasted address is the wrong page", async () => {
    await track("audible");
    renderAt("/setup/connect?connect=amazon");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Audible for iPhone/)).toBeTruthy();
    vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(within(dialog).getByRole("button", { name: /Open Amazon sign-in/ }));
    const field = await screen.findByLabelText(/Page not found/, {}, SLOW);
    fireEvent.change(field, { target: { value: "https://www.amazon.com/ap/signin?x=1" } });
    fireEvent.click(screen.getByRole("button", { name: "Use" }));
    expect(await screen.findByText(/not the “Page not found” address yet/, {}, SLOW)).toBeTruthy();
    expect(screen.getByText(/Sign-in stays open for/)).toBeTruthy();
  });

  it("offers a new Kobo code once the old one expires", async () => {
    const koboBegin = vi.fn(async () => ({ ok: true as const, code: "AB12CD", activationUrl: "https://www.kobo.com/activate", expiresAt: Date.now() - 1 }));
    const engine = fakeEngine({
      listConnections: async () => [conn("kobo")],
      koboBegin,
      getSettings: async () => settings({ trackedRetailers: ["kobo_ebook", "kobo_audiobook"] }),
    });
    renderAt("/setup/connect?connect=kobo", { engine });
    expect(await screen.findByText("That code expired before Kobo heard back.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Get a new code" }));
    await waitFor(() => expect(koboBegin).toHaveBeenCalledTimes(2));
  });

  it("shows a live Kobo code with its countdown", async () => {
    const engine = fakeEngine({
      listConnections: async () => [conn("kobo")],
      koboBegin: async () => ({ ok: true as const, code: "AB12CD", activationUrl: "https://www.kobo.com/activate", expiresAt: Date.now() + 9 * 60_000 }),
      getSettings: async () => settings({ trackedRetailers: ["kobo_ebook"] }),
    });
    renderAt("/setup/connect?connect=kobo", { engine });
    expect(await screen.findByText("Your code: A B 1 2 C D")).toBeTruthy();
    expect(screen.getByText(/Expires in/)).toBeTruthy();
    expect(screen.getByText("Waiting for Kobo…")).toBeTruthy();
  });
});

// ---- ready -----------------------------------------------------------------------------------------------------------
describe("ready", () => {
  it("says so when there is nothing to check yet", async () => {
    renderAt("/setup/ready");
    expect(await screen.findByRole("heading", { level: 1, name: /Nothing to check yet/ }, SLOW)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Go to the app" })).toBeTruthy();
  });

  it("edits the criteria sentence in place", async () => {
    await prime(async (e) => {
      await e.saveStructuralSettings({ trackedRetailers: ["chirp"] });
      const p = await e.previewExport({ name: "storygraph.csv", text: STORYGRAPH });
      if (p.ok) await e.commitExport(p.previewId, { mode: "new" });
    });
    renderAt("/setup/ready");
    const pct = await screen.findByRole("button", { name: /Minimum discount/ }, SLOW);
    fireEvent.click(pct);
    fireEvent.click(screen.getByRole("button", { name: "50%" }));
    await waitFor(async () => expect((await sample!.getSettings()).criteria.minDiscountPct).toBe(50));
    expect(screen.getByRole("button", { name: /Run my first check/ })).toBeTruthy();
  });
});

// ---- first check -----------------------------------------------------------------------------------------------------
describe("first check", () => {
  it("celebrates the first deal while the check runs", async () => {
    const f = runningEngine();
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /Checking your TBR/ })).toBeTruthy();
    expect(screen.getByText(/Keep this screen open/)).toBeTruthy();
    act(() => f.emit({ type: "deal", jobId: "j1", deal: deal("The Lighthouse Cartographer", 72) }));
    expect(await screen.findByRole("heading", { level: 1, name: /First deal found!/ })).toBeTruthy();
    expect(screen.getByText(/just dropped 72%/)).toBeTruthy();
    // A second deal right after doesn't cut the moment short; it still names the first one.
    act(() => f.emit({ type: "deal", jobId: "j1", deal: deal("Salt & Static", 80) }));
    expect(screen.getByRole("heading", { level: 1, name: /First deal found!/ })).toBeTruthy();
    expect(screen.getByText(/just dropped 72%/)).toBeTruthy();
  });

  it("ends with the deals, a failed store and a busy one, and finishes setup", async () => {
    const f = finishedEngine({
      dealsTotal: 2,
      retailers: {
        kindle: rsum({ status: "partial", skipped: 18, deals: 1 }),
        librofm: rsum({ deals: 1 }),
        kobo_ebook: rsum({ status: "failed", error: { code: "x", message: "Kobo didn't answer this time." } }),
      },
    });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /2 deals on your TBR/ })).toBeTruthy();
    expect(screen.getByText("Kobo didn’t answer — 2 of 3 checked.")).toBeTruthy();
    expect(screen.getByText(/Kindle was busy, so 18 books weren’t checked/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /See my 2 deals/ })).toBeTruthy();
    await waitFor(() => expect(f.updateSettings).toHaveBeenCalledWith({ onboarding: { status: "finished", step: "first_check" } }));
  });

  it("ends calmly when there are no deals today", async () => {
    const f = finishedEngine({ dealsTotal: 0, retailers: { librofm: rsum({}) } });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /No deals on your TBR today/ })).toBeTruthy();
    expect(screen.getByText("Next check")).toBeTruthy();
    expect(screen.getByText("Want more to choose from?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Go to the app" })).toBeTruthy();
  });

  it("explains a paused check", async () => {
    const f = finishedEngine({
      status: "failed",
      dealsTotal: 0,
      retailers: {},
      warnings: [{ code: "paused", message: "Checks are paused for now. Your list is saved.", retailer: null, at: 0 }],
    });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /Checks are paused for now/ })).toBeTruthy();
    expect(f.updateSettings).not.toHaveBeenCalled();
  });

  it("explains a stopped check", async () => {
    const f = finishedEngine({ status: "cancelled", dealsTotal: 3, retailers: {}, dealsFound: 3 });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /Check stopped/ })).toBeTruthy();
    expect(screen.getByText("The 3 deals found so far are saved.")).toBeTruthy();
  });

  it("shows a loading state, then an error card if the engine fails", async () => {
    const engine = fakeEngine({ getSettings: () => Promise.reject(new Error("boom")) });
    renderAt("/setup/check", { engine });
    expect(screen.getByRole("heading", { level: 1, name: /Checking your TBR/ })).toBeTruthy();
    expect(await screen.findByRole("heading", { level: 1, name: /didn’t start/ })).toBeTruthy();
  });
});

// ---- outside setup ---------------------------------------------------------------------------------------------------
describe("setup checklist and home redirect", () => {
  it("lists what's left on Deals, and can be hidden", async () => {
    await prime(async (e) => {
      await e.updateSettings({ onboarding: { status: "deferred", step: "stores" } });
      await e.saveStructuralSettings({ trackedRetailers: ["librofm"] });
    });
    renderAt("/deals", { extra: <SetupChecklistCard /> });
    expect(await screen.findByRole("heading", { name: "Finish setting up" }, SLOW)).toBeTruthy();
    expect(screen.getByText(/of 5 done/)).toBeTruthy();
    expect(screen.getByText("Libro.fm not connected yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Finish setting up" })).toBeNull());
  });

  it("renders nothing once setup is finished", async () => {
    await prime((e) => e.updateSettings({ onboarding: { status: "finished" } }));
    renderAt("/deals", { extra: <SetupChecklistCard /> });
    await screen.findByText("Deals page");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByRole("heading", { name: "Finish setting up" })).toBeNull();
  });

  it.each([
    [{ status: "deferred" as const }, "/deals"],
    [{ status: "finished" as const }, "/deals"],
    [{ status: "in_progress" as const, step: "stores" as const }, "/setup/stores"],
  ])("sends / by onboarding state %o → %s", async (onboarding, to) => {
    await prime((e) => e.updateSettings({ onboarding }));
    renderAt("/");
    await waitFor(() => expect(where()).toBe(to));
  });
});

// ---- fakes -----------------------------------------------------------------------------------------------------------
function settings(patch: Partial<Settings> = {}): Settings {
  return {
    region: "us",
    trackedRetailers: ["librofm"],
    criteria: { minDiscountPct: 30, maxPrice: { amount: 800, currency: "USD" } },
    memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
    onboarding: { status: "in_progress", step: "first_check", sourcesPicked: [], updatedAt: 0 },
    ...patch,
  } as Settings;
}
function conn(provider: ConnectionView["provider"]): ConnectionView {
  return { provider, retailers: [], state: "disconnected", label: null, pending: null };
}
function fakeEngine(over: Partial<Record<keyof EngineApi, unknown>>): EngineApi {
  const base: Partial<Record<keyof EngineApi, unknown>> = {
    subscribe: async () => 1,
    unsubscribe: async () => {},
    getSettings: async () => settings(),
    updateSettings: async () => settings(),
    listConnections: async () => [],
    librarySummary: async () => [],
    getRunGate: async (): Promise<RunGate> => ({ state: "cooldown", nextCheckAt: Date.now() + 8 * 3600_000, lastSucceededAt: null, retailers: [] }),
    getJob: async () => null,
    cancelSignIn: async () => {},
  };
  return { ...base, ...over } as unknown as EngineApi;
}
function deal(title: string, pct: number): DealCard {
  const m = (amount: number) => ({ charged: { amount, currency: "USD" }, display: { amount, currency: "USD" }, converted: false, unconvertible: false, ratesDate: null });
  return {
    title,
    authors: "Mara Ellison",
    format: "audiobook",
    imageUrl: null,
    best: {
      observation: { retailer: "librofm", productUrl: "https://libro.fm/x" },
      price: m(499),
      list: m(1799),
      discountPct: pct,
      qualifies: true,
      foundAt: 0,
    },
    others: [],
  } as unknown as DealCard;
}
function job(patch: Partial<JobSnapshot>): JobSnapshot {
  return {
    id: "j1", kind: "check", runId: 1, startedAt: Date.now() - 30_000, status: "running",
    retailers: [
      { retailer: "librofm", phase: "prices", done: 40, total: 189, deals: 0, note: null },
      { retailer: "kindle", phase: "library", done: 0, total: null, deals: 0, note: null },
    ],
    warnings: [], dealsFound: 0, summary: null, ...patch,
  };
}
function runningEngine() {
  let listener: ((e: EngineEvent) => void) | null = null;
  const engine = fakeEngine({
    subscribe: async (l: (e: EngineEvent) => void) => {
      listener = l;
      return 1;
    },
    getRunGate: async () => ({ state: "busy", nextCheckAt: null, lastSucceededAt: null, retailers: [] }),
    getJob: async () => job({}),
    tbrTotals: async () => ({ tbr: 189, multiList: 0, muted: 0 }),
  });
  return { engine, emit: (e: EngineEvent) => listener?.(e) };
}
function rsum(p: Partial<RunSummary["retailers"][keyof RunSummary["retailers"]]>) {
  return { status: "ok", skipReason: null, library: null, wishlist: null, priced: 10, unknown: 0, skipped: 0, deals: 0, proxyCalls: 0, error: null, ...p };
}
function finishedEngine(o: {
  dealsTotal: number;
  retailers: Record<string, unknown>;
  status?: JobSnapshot["status"];
  warnings?: JobSnapshot["warnings"];
  dealsFound?: number;
}) {
  const updateSettings = vi.fn(async () => settings());
  const items = Array.from({ length: o.dealsTotal }, (_, i) => ({ ...deal(`Book ${i}`, 60), format: i % 2 ? "ebook" : "audiobook" }));
  const engine = fakeEngine({
    updateSettings,
    getJob: async () =>
      job({
        status: o.status ?? "succeeded",
        warnings: o.warnings ?? [],
        dealsFound: o.dealsFound ?? o.dealsTotal,
        summary: { retailers: o.retailers, warnings: [], durationMs: 188_000, proxyCalls: 0, dealsFound: o.dealsTotal, tbrCount: 189 } as RunSummary,
      }),
    deals: async (): Promise<DealsPage> =>
      ({ items, total: o.dealsTotal, offset: 0, facets: { customDealTypes: [], retailers: [], formats: [] }, empty: null, latestRunId: 1, ratesDate: null }) as unknown as DealsPage,
  });
  return { engine, updateSettings };
}
