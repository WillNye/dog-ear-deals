/** "Your list" (pick one reading app, import, "Add another list?"), the region on the stores step, and the Whispersync tip. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionView, EngineApi } from "../../../engine/api";
import { ToastProvider } from "../../components";
import { addListFromFile } from "../../engine/imports";
import { EngineProvider } from "../../engine/provider";
import { createSampleEngine, type SampleEngine } from "../../engine/sample";
import { HomeRedirect, OnboardingScreen } from "./index";

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname}</output>;
}

let sample: SampleEngine | null = null;
const engines: SampleEngine[] = [];

function renderAt(path: string, engine?: EngineApi) {
  const e = engine ?? (sample = fresh());
  return render(
    <EngineProvider engine={e}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/setup/*" element={<OnboardingScreen />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </ToastProvider>
    </EngineProvider>,
  );
}
function fresh() {
  const e = createSampleEngine();
  engines.push(e);
  return e;
}
const where = () => screen.getByTestId("where").textContent;
const SLOW = { timeout: 5000 };
const csv = (name: string, text: string) => new File([text], name, { type: "text/csv" });
const STORYGRAPH = `Title,Authors,Read Status\n"Piranesi","Susanna Clarke",to-read\n"Circe","Madeline Miller",to-read\n`;
const GOODREADS = `Title,Author,Exclusive Shelf\n"Dune","Frank Herbert",to-read\n`;

async function upload(file: File) {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  sample = null;
});
afterEach(() => {
  for (const e of engines.splice(0)) e.sample.dispose();
  vi.restoreAllMocks();
});

// ---- Your list -------------------------------------------------------------------------------------------------------
describe("your list", () => {
  it("offers only reading apps, never store wishlists or Libby", async () => {
    renderAt("/setup/sources");
    await screen.findByRole("button", { name: /StoryGraph/ });
    for (const name of [/StoryGraph/, /Goodreads/, /Hardcover/, /Another spreadsheet/]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Libby|Wishlist|Audible|Libro\.fm|Chirp|Kobo/);
  });

  it("moves focus to the heading", async () => {
    renderAt("/setup/sources");
    const h1 = await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  it("picking an app goes straight to its import guide and remembers the pick", async () => {
    renderAt("/setup/sources");
    fireEvent.click(await screen.findByRole("button", { name: /Goodreads/ }));
    await waitFor(() => expect(where()).toBe("/setup/import/goodreads"));
    expect(await screen.findByRole("heading", { level: 1, name: /Add your Goodreads list/ })).toBeTruthy();
    expect(screen.getByText(/We only read these columns/)).toBeTruthy();
    expect((await sample!.getSettings()).onboarding).toMatchObject({ step: "import", sourcesPicked: ["goodreads"] });
  });

  it("“I don’t use a reading app” skips to stores", async () => {
    renderAt("/setup/sources");
    fireEvent.click(await screen.findByRole("button", { name: /I don’t use a reading app/ }));
    await waitFor(() => expect(where()).toBe("/setup/stores"));
    expect((await sample!.getSettings()).onboarding.step).toBe("stores");
  });

  it("after an import, asks “Add another list?”: add another shows the picker with the list so far, Continue goes to stores", async () => {
    renderAt("/setup/sources");
    fireEvent.click(await screen.findByRole("button", { name: /StoryGraph/ }));
    await screen.findByRole("heading", { level: 1, name: /Add your StoryGraph list/ });
    await upload(csv("storygraph.csv", STORYGRAPH));
    await screen.findByRole("heading", { level: 1, name: /2 books on your to-read list/ }, SLOW);
    expect(screen.getByRole("heading", { level: 2, name: "Add another list?" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Add another list/ }));
    await waitFor(() => expect(where()).toBe("/setup/sources"));
    expect(await screen.findByRole("heading", { level: 1, name: /Add another list\?/ }, SLOW)).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Your lists" })).getAllByRole("listitem")).toHaveLength(1), SLOW);
    expect(screen.getByRole("button", { name: /StoryGraph.*1 list added/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Goodreads/ }));
    await screen.findByRole("heading", { level: 1, name: /Add your Goodreads list/ }, SLOW);
    await upload(csv("goodreads.csv", GOODREADS));
    await screen.findByRole("heading", { level: 1, name: /1 book on your to-read list/ }, SLOW);
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Your lists" })).getAllByRole("listitem")).toHaveLength(2), SLOW);
    expect((await sample!.getSettings()).onboarding.sourcesPicked).toEqual(["storygraph", "goodreads"]);

    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
    await waitFor(() => expect(where()).toBe("/setup/stores"));
  });

  it("still offers the apps and the skip when the lists can't be read", async () => {
    const base = fresh();
    const engine = new Proxy(base, {
      get: (t, p) => (p === "listExports" ? async () => Promise.reject(new Error("boom")) : (Reflect.get(t, p) as unknown)),
    }) as EngineApi;
    renderAt("/setup/sources", engine);
    expect(await screen.findByRole("button", { name: /Goodreads/ }, SLOW)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /I don’t use a reading app/ }));
    await waitFor(() => expect(where()).toBe("/setup/stores"));
  });

  it("the picker's Continue goes to stores once a list is in", async () => {
    const e = fresh();
    expect((await addListFromFile(e, csv("goodreads.csv", GOODREADS))).ok).toBe(true);
    renderAt("/setup/sources", e);
    fireEvent.click(await screen.findByRole("button", { name: /^Continue/ }, SLOW));
    await waitFor(() => expect(where()).toBe("/setup/stores"));
  });

  it("Back is sensible: import guide → picker → welcome; stores → picker", async () => {
    renderAt("/setup/import/hardcover");
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(where()).toBe("/setup/sources"));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(where()).toBe("/setup"));
  });

  it("stores' Back returns to the picker", async () => {
    renderAt("/setup/stores");
    await screen.findByRole("switch", { name: "Check Audible" });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(where()).toBe("/setup/sources"));
  });

  it("a setup resumed at the import step reopens the last app picked", async () => {
    const e = fresh();
    await e.updateSettings({ onboarding: { status: "in_progress", step: "import", sourcesPicked: ["storygraph", "hardcover"] } });
    renderAt("/", e);
    await waitFor(() => expect(where()).toBe("/setup/import/hardcover"));
  });

  it("ignores store wishlists picked by an older version, and resumes at the picker when no app was picked", async () => {
    const e = fresh();
    await e.updateSettings({ onboarding: { status: "in_progress", step: "import", sourcesPicked: ["audible", "chirp"] } });
    renderAt("/", e);
    await waitFor(() => expect(where()).toBe("/setup/sources"));
  });

  it("shows step 2 of 5 on the picker and the import guide", async () => {
    renderAt("/setup/sources");
    expect(await screen.findByRole("progressbar", { name: "Setup progress" })).toHaveProperty("ariaValueText", "Step 2 of 5");
  });
});

// ---- stores: region -------------------------------------------------------------------------------------------------
describe("stores: region", () => {
  it("starts on the browser's guess when no region was chosen, and saves it on Continue", async () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-GB"]);
    renderAt("/setup/stores");
    expect(await screen.findByRole("button", { name: "Change region, now United Kingdom" })).toBeTruthy();
    // Chirp doesn't sell in the UK.
    expect((screen.getByRole("switch", { name: "Check Chirp" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("switch", { name: "Check Libro.fm" }));
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
    await waitFor(() => expect(where()).toBe("/setup/connect"));
    const s = await sample!.getSettings();
    expect(s.region).toBe("uk");
    expect(s.trackedRetailers).toEqual(["librofm"]);
  });

  it("keeps a region already saved", async () => {
    const e = fresh();
    await e.saveStructuralSettings({ region: "de" });
    await e.updateSettings({ onboarding: { status: "in_progress", step: "stores" } });
    renderAt("/setup/stores", e);
    expect(await screen.findByRole("button", { name: /Change region, now Germany/ })).toBeTruthy();
  });

  it("changing the region updates which stores can be picked, and drops the ones that don't sell there", async () => {
    renderAt("/setup/stores");
    fireEvent.click(await screen.findByRole("switch", { name: "Check Chirp" }));
    fireEvent.click(screen.getByRole("switch", { name: "Check Libro.fm" }));
    fireEvent.click(screen.getByRole("button", { name: /Change region/ }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("radio", { name: /Japan/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: /Change region, now Japan/ })).toBeTruthy();
    expect(screen.getByText("Chirp only sells in the US and Canada")).toBeTruthy();
    const chirp = screen.getByRole("switch", { name: "Check Chirp" }) as HTMLButtonElement;
    expect(chirp.disabled).toBe(true);
    expect(chirp.getAttribute("aria-checked")).toBe("false");
    // Nothing that sells in Japan is on, so Continue becomes Skip, and the region is still saved.
    fireEvent.click(screen.getByRole("button", { name: /Skip, I’ll choose later/ }));
    await waitFor(() => expect(where()).toBe("/setup/ready"));
    const s = await sample!.getSettings();
    expect(s.region).toBe("jp");
    expect(s.trackedRetailers).toEqual([]);
  });

  it("switching back restores the stores that were on", async () => {
    renderAt("/setup/stores");
    fireEvent.click(await screen.findByRole("switch", { name: "Check Chirp" }));
    for (const r of [/Japan/, /United States/]) {
      fireEvent.click(screen.getByRole("button", { name: /Change region/ }));
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("radio", { name: r }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(screen.getByRole("switch", { name: "Check Chirp" }).getAttribute("aria-checked")).toBe("true");
  });

  it("warns that a new region signs you out of Amazon when Amazon is connected", async () => {
    const base = fresh();
    const amazon: ConnectionView = { provider: "amazon", retailers: ["audible", "kindle"], state: "connected", label: null, pending: null };
    const engine = new Proxy(base, {
      get: (t, p) => (p === "listConnections" ? async () => [amazon] : (Reflect.get(t, p) as unknown)),
    }) as EngineApi;
    renderAt("/setup/stores", engine);
    await screen.findByRole("switch", { name: "Check Audible" });
    expect(screen.queryByText(/signs you out of Amazon/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Change region/ }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("radio", { name: /Canada/ }));
    expect(await screen.findByText(/signs you out of Amazon/)).toBeTruthy();
  });

  it("shows step 3 of 5", async () => {
    renderAt("/setup/stores");
    await screen.findByRole("switch", { name: "Check Audible" });
    expect(screen.getByRole("progressbar", { name: "Setup progress" })).toHaveProperty("ariaValueText", "Step 3 of 5");
  });
});

// ---- stores: memberships and Whispersync ----------------------------------------------------------------------------
describe("stores: memberships and Whispersync", () => {
  it("asks full membership questions", async () => {
    renderAt("/setup/stores");
    for (const s of ["Audible", "Kindle", "Kobo"]) fireEvent.click(await screen.findByRole("switch", { name: `Check ${s}` }));
    for (const q of ["Are you an active Audible Plus member?", "Are you an active Kindle Unlimited member?", "Are you an active Kobo Plus member?"]) {
      expect(screen.getByRole("radiogroup", { name: q })).toBeTruthy();
    }
  });

  it("suggests Kindle when Audible is on alone, explains why, and turns it on", async () => {
    renderAt("/setup/stores");
    await screen.findByRole("switch", { name: "Check Audible" });
    expect(screen.queryByText(/Whispersync/)).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Check Audible" }));
    expect(screen.getByText(/Turn on Kindle too\./)).toBeTruthy();
    expect(screen.getByText(/If you own a book’s Kindle ebook, Audible sells you the audiobook as an add-on/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn on Kindle" }));
    expect(screen.getByRole("switch", { name: "Check Kindle" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(/Turn on Kindle too\./)).toBeNull();
    expect(screen.getByText(/Good pair\./)).toBeTruthy();
  });

  it("says nothing about Whispersync for Kindle alone, or in Canada (where it isn't priced)", async () => {
    renderAt("/setup/stores");
    fireEvent.click(await screen.findByRole("switch", { name: "Check Kindle" }));
    expect(screen.queryByText(/Whispersync/)).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Check Audible" }));
    expect(screen.getByText(/Whispersync/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Change region/ }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("radio", { name: /Canada/ }));
    await waitFor(() => expect(screen.queryByText(/Whispersync/)).toBeNull());
  });
});
