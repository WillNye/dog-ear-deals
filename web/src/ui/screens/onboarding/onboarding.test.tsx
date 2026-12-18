import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectionView, DealCard, DealsPage, EngineApi, EngineEvent, JobSnapshot, RunGate, RunSummary, Settings,
} from "../../../engine/api";
import { ToastProvider } from "../../components";
import { engineError } from "../../engine/errors";
import { EngineProvider } from "../../engine/provider";
import { createSampleEngine, type SampleEngine } from "../../engine/sample";
import { CriteriaSentence } from "./CriteriaSentence";
import { HomeRedirect, OnboardingScreen, SetupChecklistCard } from "./index";

// ---- harness ---------------------------------------------------------------------------------------------------------
function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

/** The sample engine a test renders with when it brings none of its own (to read back what was saved). */
let sample: SampleEngine | null = null;

function renderAt(path: string, { engine, extra }: { engine?: EngineApi; extra?: ReactNode } = {}) {
  const e = engine ?? (sample = createSampleEngine());
  return render(
    <EngineProvider engine={e}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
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

// ---- welcome (the landing page) ------------------------------------------------------------------------------------
describe("welcome", () => {
  it("sends a first visit from / to setup, and Let's go saves progress without choosing a region", async () => {
    renderAt("/");
    expect(await screen.findByRole("heading", { level: 1, name: /Deals on your TBR/ })).toBeTruthy();
    expect(where()).toBe("/setup");
    const before = (await sample!.getSettings()).region;
    expect(screen.queryByText(/Shopping in/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Change region/ })).toBeNull();
    const go = screen.getAllByRole("button", { name: /Let’s go/ });
    await waitFor(() => expect((go[0] as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(go[0]);
    await waitFor(() => expect(where()).toBe("/setup/sources"));
    const s = await sample!.getSettings();
    expect(s.onboarding).toMatchObject({ status: "in_progress", step: "sources" });
    expect(s.region).toBe(before);
  });

  it("repeats Let's go at the end of the page", async () => {
    renderAt("/setup");
    await screen.findByRole("heading", { level: 1, name: /Deals on your TBR/ });
    const go = screen.getAllByRole("button", { name: /Let’s go/ });
    expect(go.length).toBeGreaterThanOrEqual(2);
    const last = go[go.length - 1];
    expect(within(screen.getByRole("region", { name: /Ready to see/ })).getByRole("button", { name: /Let’s go/ })).toBe(last);
    await waitFor(() => expect((last as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(last);
    await waitFor(() => expect(where()).toBe("/setup/sources"));
  });

  it("shows the seven real books with Amazon cover art, falling back to a drawn cover if one fails", async () => {
    renderAt("/setup");
    const shelf = await screen.findByRole("list", { name: "An example to-read list" });
    const items = within(shelf).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "The Count of Monte Cristo by Alexandre Dumas",
      "Fourth Wing by Rebecca Yarros",
      "Pride and Prejudice by Jane Austen",
      "Project Hail Mary by Andy Weir",
      "A Court of Thorns and Roses by Sarah J. Maas",
      "Dungeon Crawler Carl by Matt Dinniman",
      "The Love Hypothesis by Ali Hazelwood",
    ]);
    const imgs = shelf.querySelectorAll("img");
    expect(imgs).toHaveLength(7);
    for (const img of imgs) expect(img.getAttribute("src")).toMatch(/^https:\/\/m\.media-amazon\.com\/images\/I\//);
    // No made-up titles anywhere on the page.
    expect(document.body.textContent).not.toMatch(/Salt & Static|Everything We Borrow|Ninety Days of Rain|Quiet Orchard/);
    fireEvent.error(imgs[0]);
    expect(items[0].querySelector("img")).toBeNull();
    expect(items[0].textContent).toContain("The Count of Monte Cristo");
  });

  it("labels every price on the page as an example", async () => {
    renderAt("/setup");
    const deals = await screen.findByRole("region", { name: /Your rules/ });
    const cards = within(deals).getAllByRole("article");
    expect(cards).toHaveLength(3);
    for (const card of cards) expect(within(card).getByText("Example")).toBeTruthy();
    expect(within(deals).getByText(/made-up prices/)).toBeTruthy();
    expect(within(screen.getByRole("region", { name: /Own the ebook/ })).getByText("Example")).toBeTruthy();
  });

  it("covers the stores, regions, privacy and FAQ, and links to the code", async () => {
    renderAt("/setup");
    await screen.findByRole("heading", { level: 1, name: /Deals on your TBR/ });
    for (const name of [/How it works|Three steps/, /Five stores/, /Own the ebook/, /Already a member/, /your store/, /stay with you/, /Questions/]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeTruthy();
    }
    const stores = within(screen.getByRole("region", { name: /Five stores/ }));
    expect(stores.getAllByText("Every region but Brazil")).toHaveLength(2);
    expect(stores.getByText("The US and Canada")).toBeTruthy();
    expect(screen.getByText("Brazil").closest("li")?.textContent).toContain("Kobo");
    const code = screen.getByRole("link", { name: /View the code on GitHub/ });
    expect(code.getAttribute("href")).toBe("https://github.com/WillNye/dog-ear-deals");
    expect(code.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("Does it cost anything?").closest("details")).toBeTruthy();
  });

  it("offers no way to skip setup", async () => {
    renderAt("/setup");
    await screen.findByRole("heading", { level: 1, name: /Deals on your TBR/ });
    expect(screen.queryByRole("button", { name: "Set up later" })).toBeNull();
    renderAt("/setup/stores");
    await screen.findByRole("heading", { level: 1, name: /stores/i });
    expect(screen.queryByRole("button", { name: "Set up later" })).toBeNull();
  });
});

// ---- sources and import --------------------------------------------------------------------------------------------
// The reading-app picker ("Your list") is tested in setupFlow.test.tsx.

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

  it("a second file from the same app always adds a new card, with no replace prompt", async () => {
    renderAt("/setup/import/goodreads");
    await screen.findByRole("heading", { level: 1, name: /Goodreads/ });
    await upload(csv("goodreads.csv", GOODREADS(["One", "Two"])));
    fireEvent.click(await screen.findByRole("button", { name: /Add another list/ }, SLOW));
    fireEvent.click(await screen.findByRole("button", { name: /Goodreads/ }, SLOW));
    await screen.findByRole("heading", { level: 1, name: /Add your Goodreads list/ }, SLOW);
    await upload(csv("goodreads-2.csv", GOODREADS(["Three"])));
    await waitFor(async () => expect(await sample!.listExports()).toHaveLength(2), SLOW);
    expect(screen.queryByText(/replace/i)).toBeNull();
    expect(screen.queryByText(/keep both/i)).toBeNull();
    // Engine refetches are throttled (one per second at most), so the second card can trail the first.
    await waitFor(
      () => expect(within(screen.getByRole("list", { name: /Your lists/ })).getAllByRole("listitem")).toHaveLength(2),
      SLOW,
    );
  });

  it("adds a second StoryGraph file as its own list when the engine asks to choose (the contract's needs_choice)", async () => {
    const base = await prime(async () => {});
    // Like the real engine: mode "new" with a list from the same app already there answers needs_choice.
    const commit = vi.fn(async (...[id, choice]: Parameters<EngineApi["commitExport"]>) => {
      if (choice?.mode === "new" && (await base.listExports()).some((e) => e.kind === "storygraph")) {
        return { ok: false as const, error: "needs_choice" as const };
      }
      return base.commitExport(id, choice);
    });
    const strict = new Proxy(base, {
      get: (t, p) => (p === "commitExport" ? commit : (Reflect.get(t, p) as unknown)),
    }) as EngineApi;
    renderAt("/setup/import/storygraph", { engine: strict });
    await screen.findByRole("heading", { level: 1, name: /StoryGraph/ });
    await upload(csv("storygraph.csv", STORYGRAPH));
    await screen.findByRole("heading", { level: 1, name: /3 books on your to-read list/ }, SLOW);
    fireEvent.click(screen.getByRole("button", { name: /Add another list/ }));
    fireEvent.click(await screen.findByRole("button", { name: /StoryGraph/ }, SLOW));
    await screen.findByRole("heading", { level: 1, name: /Add your StoryGraph list/ }, SLOW);
    await upload(csv("storygraph-partner.csv", `Title,Authors,Read Status\n"Middlemarch","George Eliot",to-read\n`));
    expect(await screen.findByRole("heading", { level: 1, name: /1 book on your to-read list/ }, SLOW)).toBeTruthy();
    expect(screen.queryByText("That file didn’t open")).toBeNull();
    expect(commit).toHaveBeenLastCalledWith(expect.any(String), { mode: "keepBoth" });
    const lists = await base.listExports();
    expect(lists.filter((e) => e.kind === "storygraph")).toHaveLength(2);
    await waitFor(
      () => expect(within(screen.getByRole("list", { name: /Your lists/ })).getAllByRole("listitem")).toHaveLength(2),
      SLOW,
    );
  });

  it("refuses a file that isn't a .csv before reading it, like Your lists", async () => {
    renderAt("/setup/import/goodreads");
    await screen.findByRole("heading", { level: 1, name: /Goodreads/ });
    await upload(new File(["%PDF"], "library.pdf", { type: "application/pdf" }));
    expect(await screen.findByText("That isn’t a .csv file", {}, SLOW)).toBeTruthy();
    expect(await sample!.listExports()).toHaveLength(0);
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

  it("Chirp alone still offers the connect step: signing in brings in its wishlist", async () => {
    renderAt("/setup/stores");
    fireEvent.click(await screen.findByRole("switch", { name: "Check Chirp" }));
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
    await waitFor(() => expect(where()).toBe("/setup/connect"));
  });

  it("no store skips the connect step", async () => {
    renderAt("/setup/stores");
    fireEvent.click(await screen.findByRole("button", { name: /Skip, I’ll choose later/ }));
    await waitFor(() => expect(where()).toBe("/setup/ready"));
  });
});

// ---- connect ---------------------------------------------------------------------------------------------------------
describe("connect", () => {
  async function track(...retailers: Settings["trackedRetailers"]) {
    await prime((e) => e.saveStructuralSettings({ trackedRetailers: retailers }));
  }

  it("Continue never takes a finished setup back to in progress", async () => {
    const engine = await prime(async (e) => {
      await e.saveStructuralSettings({ trackedRetailers: ["librofm"] });
      await e.updateSettings({ onboarding: { status: "finished", step: "first_check" } });
    });
    renderAt("/setup/connect", { engine });
    fireEvent.click(await screen.findByRole("button", { name: /Continue/ }, SLOW));
    await waitFor(() => expect(where()).toBe("/setup/ready"));
    expect((await engine.getSettings()).onboarding).toMatchObject({ status: "finished", step: "ready" });
  });

  it("shows Libro.fm's wrong-password message, and never keeps the password", async () => {
    await track("librofm");
    renderAt("/setup/connect?connect=librofm");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Sent once to sign you in. We never keep your password.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "reader@example.com" } });
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in to Libro.fm" }));
    expect(await within(dialog).findByRole("alert", {}, SLOW)).toHaveProperty("textContent", expect.stringMatching(/Libro.fm didn’t recognise that email and password\./));
  });

  it("clears the password after “Do this later”", async () => {
    await track("librofm");
    renderAt("/setup/connect?connect=librofm");
    let dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Do this later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Deferred now: the card says so, and offers Connect again.
    expect(screen.getByText(/Skipped until you connect/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("tells anonymous Chirp users to sign in for the wishlist", async () => {
    await prime(async (e) => {
      await e.saveStructuralSettings({ trackedRetailers: ["chirp", "librofm"] });
      await e.updateSettings({ onboarding: { status: "in_progress", step: "connect", sourcesPicked: [] } });
    });
    renderAt("/setup/connect");
    expect(await screen.findByText(/Sign in to bring in your Chirp wishlist/)).toBeTruthy();
    expect(screen.queryByText(/Chirp’s wishlist brings in only/)).toBeNull();
  });

  it("shows friendly copy, not the engine's message, when Kobo fails", async () => {
    const engine = fakeEngine({
      listConnections: async () => [conn("kobo")],
      koboBegin: async () => ({ ok: false as const, error: "disabled", message: "proxy kill switch engaged" }),
      getSettings: async () => settings({ trackedRetailers: ["kobo_ebook"] }),
    });
    renderAt("/setup/connect?connect=kobo", { engine });
    expect(await screen.findByText("Sign-in is paused for now. Try again later.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/proxy/);
  });

  it("says the browser check didn't finish when Kobo can't be reached for that reason", async () => {
    const engine = fakeEngine({
      listConnections: async () => [conn("kobo")],
      koboBegin: async () => ({ ok: false as const, error: "verification_failed", message: "x" }),
      getSettings: async () => settings({ trackedRetailers: ["kobo_ebook"] }),
    });
    renderAt("/setup/connect?connect=kobo", { engine });
    expect(await screen.findByText("Kobo didn’t connect")).toBeTruthy();
    expect(await screen.findByText(/quick browser check didn’t finish/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/isn’t answering/);
  });

  it("says the browser check didn't finish when Amazon sign-in fails for that reason", async () => {
    await track("audible");
    renderAt("/setup/connect?connect=amazon");
    vi.spyOn(sample!, "amazonComplete").mockResolvedValue({ ok: false, error: "verification_failed", message: "x" });
    const dialog = await screen.findByRole("dialog");
    vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(within(dialog).getByRole("button", { name: /Open Amazon sign-in/ }));
    const field = await screen.findByLabelText(/Page not found/, {}, SLOW);
    fireEvent.change(field, { target: { value: "https://www.amazon.com/ap/maplanding?x=1" } });
    fireEvent.click(screen.getByRole("button", { name: "Use" }));
    expect(await screen.findByText(/quick browser check didn’t finish/, {}, SLOW)).toBeTruthy();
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

  it("finishes Amazon from the share sheet: share=1 reads the shared address once, then drops the flag", async () => {
    // The service worker kept the shared "Page not found" address and sent the app here.
    const { handleShareTarget } = await import("../../engine/shareInbox");
    const entries = new Map<string, Response>();
    const cache = {
      match: vi.fn(async (k: string) => entries.get(k)?.clone()),
      put: async (k: string, r: Response) => void entries.set(k, r),
      delete: async (k: string) => entries.delete(k),
      keys: async () => [...entries.keys()].map((k) => new Request(k)),
    };
    vi.stubGlobal("caches", { open: async () => cache, delete: async () => true });
    try {
      await prime(async (e) => {
        await e.saveStructuralSettings({ trackedRetailers: ["audible"] });
        await e.amazonBegin();
      });
      const scope = new URL(import.meta.env.BASE_URL, location.origin).href;
      const form = new FormData();
      form.set("url", "https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANxyz");
      await handleShareTarget(new Request(scope + "share-target", { method: "POST", body: form }), caches, scope, Date.now());

      renderAt("/setup/connect?connect=amazon&share=1");
      await waitFor(() => expect(where()).toBe("/setup/connect"), SLOW);
      expect(await screen.findByText("Amazon connected")).toBeTruthy();
      // One read (the POST's sweep found nothing to look at, the inbox being empty then).
      expect(cache.match).toHaveBeenCalledTimes(1);
      expect(entries.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 10_000);

  it("on the installed Android app, the share landing and the visibility check submit the shared code once", async () => {
    const { handleShareTarget } = await import("../../engine/shareInbox");
    const entries = new Map<string, Response>();
    // Cache Storage is slow enough that the second reader's match lands before the first reader's delete.
    const cache = {
      match: async (k: string) => {
        const hit = entries.get(k)?.clone();
        await new Promise((r) => setTimeout(r, 40));
        return hit;
      },
      put: async (k: string, r: Response) => void entries.set(k, r),
      delete: async (k: string) => entries.delete(k),
      keys: async () => [...entries.keys()].map((k) => new Request(k)),
    };
    vi.stubGlobal("caches", { open: async () => cache, delete: async () => true });
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile");
    Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
    try {
      const scope = new URL(import.meta.env.BASE_URL, location.origin).href;
      const form = new FormData();
      form.set("url", "https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANxyz");
      await handleShareTarget(new Request(scope + "share-target", { method: "POST", body: form }), caches as CacheStorage, scope, Date.now());

      let connected = false;
      // Connections answer late, so the sheet opens on "intro" (the share read starts) and then moves to "return"
      // (the visibility check reads at once).
      let answer!: () => void;
      const late = new Promise<void>((r) => (answer = r));
      const amazon = (): ConnectionView => ({
        ...conn("amazon"),
        state: connected ? "connected" : "disconnected",
        pending: connected ? null : { kind: "amazon", expiresAt: Date.now() + 10 * 60_000 },
      });
      const amazonComplete = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 30));
        connected = true;
        return { ok: true as const, connection: amazon() };
      });
      const engine = fakeEngine({
        getSettings: async () => settings({ trackedRetailers: ["audible"] }),
        listConnections: async () => {
          await late;
          return [amazon()];
        },
        amazonComplete,
      });
      renderAt("/setup/connect?connect=amazon&share=1", { engine });
      await screen.findByRole("dialog");
      await act(async () => answer());
      await waitFor(() => expect(amazonComplete).toHaveBeenCalled());
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await new Promise((r) => setTimeout(r, 100));
      });
      expect(amazonComplete).toHaveBeenCalledTimes(1);
      expect(entries.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      delete (navigator as { standalone?: boolean }).standalone;
    }
  });

  it("offers a new Kobo sign-in link once the old one expires", async () => {
    const koboBegin = vi.fn(async () => ({ ok: true as const, code: "AB12CD", activationUrl: "https://www.kobo.com/activate", expiresAt: Date.now() - 1 }));
    const engine = fakeEngine({
      listConnections: async () => [conn("kobo")],
      koboBegin,
      getSettings: async () => settings({ trackedRetailers: ["kobo_ebook", "kobo_audiobook"] }),
    });
    renderAt("/setup/connect?connect=kobo", { engine });
    // The sheet's clock ticks once a second, so "expired" can take up to a second to show.
    expect(await screen.findByText("That sign-in link expired before Kobo heard back.", {}, SLOW)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Get a new link" }));
    await waitFor(() => expect(koboBegin).toHaveBeenCalledTimes(2));
  });

  it("offers one Kobo sign-in button that opens Kobo in a new tab, then waits", async () => {
    const engine = fakeEngine({
      listConnections: async () => [conn("kobo")],
      koboBegin: async () => ({ ok: true as const, code: "AB12CD", activationUrl: "https://auth.kobobooks.com/ActivateOnWeb/Start?code=AB12CD", expiresAt: Date.now() + 9 * 60_000 }),
      getSettings: async () => settings({ trackedRetailers: ["kobo_ebook"] }),
    });
    renderAt("/setup/connect?connect=kobo", { engine });
    const link = await screen.findByRole("link", { name: /Sign in to Kobo/ });
    expect(link.getAttribute("href")).toBe("https://auth.kobobooks.com/ActivateOnWeb/Start?code=AB12CD");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.queryByText(/AB12CD|Expires in|Copy code/)).toBeNull();
    expect(screen.queryByText("Waiting for Kobo…")).toBeNull();
    fireEvent.click(link);
    expect(screen.getByText("Waiting for Kobo…")).toBeTruthy();
  });
});

// ---- ready -----------------------------------------------------------------------------------------------------------
describe("ready", () => {
  it("says so when there is nothing to check yet", async () => {
    renderAt("/setup/ready");
    expect(await screen.findByRole("heading", { level: 1, name: /Nothing to check yet/ }, SLOW)).toBeTruthy();
    const toApp = await screen.findByRole("button", { name: "Go to the app" });
    expect(screen.getByRole("button", { name: /Add your list/ })).toBeTruthy();
    const before = (await sample!.getSettings()).onboarding.status;
    fireEvent.click(toApp);
    await waitFor(() => expect(where()).toBe("/deals"));
    // Leaving saves nothing: setup is still unfinished, so opening the app again resumes it.
    expect((await sample!.getSettings()).onboarding.status).toBe(before);
    expect(before).not.toBe("finished");
  });

  it("asks for the list first when there is none, even if a store needs a sign-in", async () => {
    await prime(async (e) => {
      await e.saveStructuralSettings({ trackedRetailers: ["audible", "kindle"] });
    });
    renderAt("/setup/ready");
    expect(await screen.findByRole("heading", { level: 1, name: /Nothing to check yet/ }, SLOW)).toBeTruthy();
    // The heading shows while the list is still loading too: wait for the words that need it.
    expect(await screen.findByText(/sign in to Amazon/, {}, SLOW)).toBeTruthy();
    const add = screen.getByRole("button", { name: /Add your list/ });
    const connect = screen.getByRole("button", { name: "Connect Amazon" });
    // Add your list is the primary action; connecting comes after it.
    expect(add.compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(connect);
    await waitFor(() => expect(where()).toBe("/setup/connect?connect=amazon"));
  });

  it("offers Try again when the list can't be read, instead of loading forever", async () => {
    const base = await prime(async () => {});
    let fail = true;
    const flaky = new Proxy(base, {
      get: (t, p) =>
        p === "tbrTotals"
          ? async () => {
              if (fail) throw new Error("storage");
              return t.tbrTotals();
            }
          : (Reflect.get(t, p) as unknown),
    }) as EngineApi;
    renderAt("/setup/ready", { engine: flaky });
    const alert = await screen.findByRole("alert", {}, SLOW);
    expect(alert.textContent).toMatch(/couldn’t load your list/);
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: /Nothing to check yet/ }, SLOW)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks for a sign-in, not a list, when the list is there but no store can price", async () => {
    await prime(async (e) => {
      await e.saveStructuralSettings({ trackedRetailers: ["audible", "kindle"] });
      const p = await e.previewExport({ name: "storygraph.csv", text: STORYGRAPH });
      if (p.ok) await e.commitExport(p.previewId, { mode: "new" });
    });
    renderAt("/setup/ready");
    expect(await screen.findByRole("heading", { level: 1, name: /Connect a store to check prices/ }, SLOW)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add your list/ })).toBeNull();
    expect(await screen.findByText(/Your list is ready, with 3 books/)).toBeTruthy();
    expect(screen.getByText(/Chirp needs no sign-in/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Connect Amazon/ }));
    await waitFor(() => expect(where()).toBe("/setup/connect?connect=amazon"));
  });

  it("asks for a store when the list is there but no store is picked", async () => {
    await prime(async (e) => {
      const p = await e.previewExport({ name: "storygraph.csv", text: STORYGRAPH });
      if (p.ok) await e.commitExport(p.previewId, { mode: "new" });
    });
    renderAt("/setup/ready");
    expect(await screen.findByRole("heading", { level: 1, name: /Pick a store to check/ }, SLOW)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Choose stores/ }));
    await waitFor(() => expect(where()).toBe("/setup/stores"));
  });

  it("ticks only stores that can check prices", async () => {
    await prime(async (e) => {
      await e.saveStructuralSettings({ trackedRetailers: ["chirp", "librofm"] });
      const p = await e.previewExport({ name: "storygraph.csv", text: STORYGRAPH });
      if (p.ok) await e.commitExport(p.previewId, { mode: "new" });
    });
    renderAt("/setup/ready");
    const stores = await screen.findByRole("list", {}, SLOW).then(() => screen.getByRole("heading", { name: /2 stores/ }).closest("section")!);
    const items = within(stores).getAllByRole("listitem");
    const libro = items.find((li) => li.textContent?.includes("Libro.fm"))!;
    const chirp = items.find((li) => li.textContent?.includes("Chirp"))!;
    expect(libro.textContent).toMatch(/Not connected/);
    expect(within(libro).queryByLabelText("ready")).toBeNull();
    expect(within(libro).getByRole("link", { name: "Connect Libro.fm" }).getAttribute("href")).toBe("/setup/connect?connect=librofm");
    expect(within(chirp).getByLabelText("ready")).toBeTruthy();
    expect(chirp.textContent).toMatch(/no sign-in/);
  });

  it("brings the criteria editor into view when it opens", async () => {
    await prime(async (e) => {
      await e.saveStructuralSettings({ trackedRetailers: ["chirp"] });
      const p = await e.previewExport({ name: "storygraph.csv", text: STORYGRAPH });
      if (p.ok) await e.commitExport(p.previewId, { mode: "new" });
    });
    const spy = vi.spyOn(Element.prototype, "scrollIntoView");
    renderAt("/setup/ready");
    fireEvent.click(await screen.findByRole("button", { name: /Price cap/ }, SLOW));
    await waitFor(() => expect(spy).toHaveBeenCalled());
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

describe("criteria sentence bounds", () => {
  const inr = (rupees: number) => ({ minDiscountPct: 30, maxPrice: { amount: rupees * 100, currency: "INR" as const } });

  it("lets the rupee price cap go past the largest quick pick, up to ₹20,000 and down to ₹10", async () => {
    const onSave = vi.fn(() => Promise.resolve());
    const { rerender } = render(<CriteriaSentence criteria={inr(1500)} region="in" onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: /Price cap/ }));
    const up = screen.getByRole("button", { name: "Increase Price cap" });
    expect((up as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(up);
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(inr(1510)));

    rerender(<CriteriaSentence criteria={inr(20_000)} region="in" onSave={onSave} />);
    expect((screen.getByRole("button", { name: "Increase Price cap" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<CriteriaSentence criteria={inr(10)} region="in" onSave={onSave} />);
    expect((screen.getByRole("button", { name: "Decrease Price cap" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows its own words when the engine refuses the criteria, never the engine's message", async () => {
    const onSave = vi.fn(() => Promise.reject(engineError("invalid_criteria", "Enter a discount of at least 5%")));
    render(<CriteriaSentence criteria={inr(1500)} region="in" onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: /Minimum discount/ }));
    fireEvent.click(screen.getByRole("button", { name: "50%" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Those values can’t be saved. Try a different discount or price.");
    expect(document.body.textContent).not.toMatch(/invalid_criteria/);
  });
});

// ---- first check -----------------------------------------------------------------------------------------------------
describe("first check", () => {
  it("celebrates the first deal while the check runs", async () => {
    const f = runningEngine();
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /Checking your TBR/ })).toBeTruthy();
    expect(screen.getByText(/Keep this screen open/)).toBeTruthy();
    expect(screen.getByText(/until the check finishes/)).toBeTruthy();
    // No made-up time estimate, on screen or in the announcement.
    expect(document.body.textContent).not.toMatch(/minute/i);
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
    // Each deal counts once, at its cheapest store, so the rows add up to the headline.
    const rows = within(screen.getByRole("list", { name: /Best price at/ })).getAllByRole("listitem");
    expect(rows.find((r) => r.textContent?.includes("Libro.fm"))?.textContent).toMatch(/2 deals/);
    expect(rows.find((r) => r.textContent?.includes("Kindle"))?.textContent).toMatch(/None cheapest here/);
    await waitFor(() => expect(screen.getAllByRole("status").some((el) => el.textContent === "Check finished. 2 deals on your TBR.")).toBe(true));
    await waitFor(() => expect(f.updateSettings).toHaveBeenCalledWith({ onboarding: { status: "finished", step: "first_check" } }));
  });

  it("See my deals replaces the ending, so Back from Deals doesn't return to it", async () => {
    const f = finishedEngine({ dealsTotal: 2, retailers: { librofm: rsum({ deals: 2 }) } });
    let back: (() => void) | null = null;
    function Back() {
      const navigate = useNavigate();
      useEffect(() => {
        back = () => navigate(-1);
      });
      return null;
    }
    render(
      <EngineProvider engine={f.engine}>
        <ToastProvider>
          <MemoryRouter initialEntries={["/setup/ready", "/setup/check"]} initialIndex={1}>
            <Routes>
              <Route path="/setup/*" element={<OnboardingScreen />} />
              <Route path="/deals" element={<h1>Deals page</h1>} />
            </Routes>
            <Back />
            <Where />
          </MemoryRouter>
        </ToastProvider>
      </EngineProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /See my 2 deals/ }));
    await waitFor(() => expect(where()).toBe("/deals"));
    act(() => back!());
    await waitFor(() => expect(where()).toBe("/setup/ready"));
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

  it("explains a failed check in its own words", async () => {
    const f = finishedEngine({
      status: "failed",
      dealsTotal: 0,
      retailers: {},
      warnings: [{ code: "network", message: "Couldn't reach the proxy", retailer: null, at: 0 }],
    });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /didn’t finish/ })).toBeTruthy();
    expect(screen.getByText("We couldn’t reach the stores this time.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/proxy/);
  });

  it("explains a check the relay turned away as a pause, not a connection problem", async () => {
    const f = finishedEngine({
      status: "failed",
      dealsTotal: 0,
      retailers: {},
      warnings: [{ code: "relay_refused", message: "x", retailer: null, at: 0 }],
    });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByText("Checks are paused")).toBeTruthy();
    expect(screen.getByText("The relay is turning requests away right now, usually because it reached its monthly budget or saw too many requests in a short time. Try again later.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/connection/);
  });

  it("explains a stopped check", async () => {
    const f = finishedEngine({ status: "cancelled", dealsTotal: 3, retailers: {}, dealsFound: 3 });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /Check stopped/ })).toBeTruthy();
    expect(screen.getByText("The 3 deals found so far are saved.")).toBeTruthy();
  });

  it("a stopped check counts what was saved, not the deals shown while it ran", async () => {
    const none = { items: [], total: 0, offset: 0, facets: { customDealTypes: [], retailers: [], formats: [] }, empty: null, latestRunId: 1, ratesDate: null };
    const f = runningEngine({ deals: async () => none as unknown as DealsPage });
    renderAt("/setup/check", { engine: f.engine });
    expect(await screen.findByRole("heading", { level: 1, name: /Checking your TBR/ })).toBeTruthy();
    act(() => f.emit({ type: "deal", jobId: "j1", deal: deal("The Lighthouse Cartographer", 72) }));
    act(() => f.emit({ type: "deal", jobId: "j1", deal: deal("Salt & Static", 80) }));
    const summary = { retailers: {}, warnings: [], durationMs: 9_000, proxyCalls: 0, dealsFound: 0, tbrCount: 189 } as RunSummary;
    act(() => f.emit({ type: "job", job: job({ status: "cancelled", dealsFound: 0, summary }) }));
    expect(await screen.findByRole("heading", { level: 1, name: /Check stopped/ })).toBeTruthy();
    expect(screen.getByText("Nothing was found before it stopped. Your list is saved.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /See my deals/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Go to the app/ })).toBeTruthy();
  });

  it("skips a tracked store that isn't connected instead of failing to start, and says so", async () => {
    let listener: ((e: EngineEvent) => void) | null = null;
    const startCheck = vi.fn(async () => ({ ok: true as const, jobId: "j1" }));
    const engine = fakeEngine({
      subscribe: async (l: (e: EngineEvent) => void) => {
        listener = l;
        return 1;
      },
      getRunGate: async (): Promise<RunGate> => ({
        state: "ready", nextCheckAt: null, lastSucceededAt: null,
        retailers: [
          { retailer: "librofm", provider: "librofm", tracked: true, status: "ready" },
          { retailer: "kobo_ebook", provider: "kobo", tracked: true, status: "not_connected" },
          { retailer: "kobo_audiobook", provider: "kobo", tracked: false, status: "not_connected" },
        ],
      }),
      startCheck,
      getJob: async () =>
        job({
          retailers: [
            { retailer: "librofm", phase: "prices", done: 4, total: 189, deals: 0, note: null },
            { retailer: "kobo_ebook", phase: "skipped", done: 0, total: null, deals: 0, note: null },
          ],
        }),
      tbrTotals: async () => ({ tbr: 189, multiList: 0, muted: 0 }),
    });
    render(
      <EngineProvider engine={engine}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: "/setup/check", state: { start: true } }]}>
            <Routes>
              <Route path="/setup/*" element={<OnboardingScreen />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </EngineProvider>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: /Checking your TBR/ })).toBeTruthy();
    expect(startCheck).toHaveBeenCalledWith({ skip: ["kobo_ebook"] });
    expect(await screen.findByText("Kobo isn’t connected, so we skipped it.")).toBeTruthy();
    expect(listener).not.toBeNull();
  });

  it("says which store needs a sign-in when the engine refuses for it, instead of the error card", async () => {
    let gateReads = 0;
    const startCheck = vi.fn(async () => ({ ok: false as const, reason: "needs_connection" as never }));
    const engine = fakeEngine({
      // The first read is stale (Kobo looked connected); by the refusal it reads expired.
      getRunGate: async (): Promise<RunGate> => ({
        state: "ready", nextCheckAt: null, lastSucceededAt: null,
        retailers: [
          { retailer: "librofm", provider: "librofm", tracked: true, status: "ready" },
          { retailer: "kobo_ebook", provider: "kobo", tracked: true, status: gateReads++ === 0 ? "ready" : "expired" },
        ],
      }),
      startCheck,
      getJob: async () => null,
      tbrTotals: async () => ({ tbr: 189, multiList: 0, muted: 0 }),
    });
    render(
      <EngineProvider engine={engine}>
        <ToastProvider>
          <MemoryRouter initialEntries={[{ pathname: "/setup/check", state: { start: true } }]}>
            <Routes>
              <Route path="/setup/*" element={<OnboardingScreen />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </EngineProvider>,
    );
    expect(await screen.findByText("Kobo’s sign-in expired, so we skipped it.", { exact: false })).toBeTruthy();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    expect(screen.getByRole("link", { name: "Reconnect Kobo" }).getAttribute("href")).toBe("/setup/connect?connect=kobo");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(startCheck).toHaveBeenLastCalledWith({ skip: ["kobo_ebook"] }));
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
      await e.updateSettings({ onboarding: { status: "in_progress", step: "stores" } });
      await e.saveStructuralSettings({ trackedRetailers: ["librofm"] });
    });
    renderAt("/deals", { extra: <SetupChecklistCard /> });
    expect(await screen.findByRole("heading", { name: "Finish setting up" }, SLOW)).toBeTruthy();
    expect(screen.getByText(/of 5 done/)).toBeTruthy();
    expect(screen.getByText("Libro.fm not connected yet")).toBeTruthy();
    expect(screen.queryByText(/minutes?/)).toBeNull();
    expect(screen.getByRole("link", { name: /Where you shop/ }).getAttribute("href")).toBe("/setup/stores");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Finish setting up" })).toBeNull());
  });

  it("“Check anyway” leaves an unfinished setup unfinished", async () => {
    await prime(async (e) => {
      await e.updateSettings({ onboarding: { status: "in_progress", step: "stores" } });
      await e.saveStructuralSettings({ trackedRetailers: ["chirp"] });
      const p = await e.previewExport({ name: "storygraph.csv", text: STORYGRAPH });
      if (p.ok) await e.commitExport(p.previewId, { mode: "new" });
    });
    renderAt("/deals", { extra: <SetupChecklistCard /> });
    fireEvent.click(await screen.findByRole("button", { name: "Check anyway" }, SLOW));
    await waitFor(() => expect(where()).toBe("/setup/check"));
    expect((await sample!.getSettings()).onboarding.status).toBe("in_progress");
    await act(async () => {
      await sample!.cancelJob();
    });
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
    [{ status: "finished" as const }, "/deals"],
    [{ status: "not_started" as const }, "/setup"],
    // A device that chose the old "Set up later" resumes setup where it was left.
    [{ status: "deferred" as const, step: "connect" as const }, "/setup/connect"],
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
function runningEngine(over: Parameters<typeof fakeEngine>[0] = {}) {
  let listener: ((e: EngineEvent) => void) | null = null;
  const engine = fakeEngine({
    ...over,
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
