import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineApi } from "../../../engine/api";
import { criteriaFieldErrors } from "../../components";
import { engineError } from "../../engine/errors";
import { EngineProvider } from "../../engine/provider";
import { createSampleEngine, isSampleEngine, type SampleEngine } from "../../engine/sample";
import { AppRoutes } from "../../routes";
import { clearDraft } from "./draft";

let path = "";
function PathProbe() {
  const loc = useLocation();
  useEffect(() => {
    path = loc.pathname;
  });
  return null;
}

let engine: SampleEngine;

async function makeEngine(): Promise<SampleEngine> {
  // The app shell starts the engine (init) itself.
  return createSampleEngine({ storage: null, speed: 50, preset: "onboarded", reset: true });
}

function renderAt(url: string, eng: EngineApi = engine) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <EngineProvider engine={eng}>
        <AppRoutes />
        <PathProbe />
      </EngineProvider>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  engine = await makeEngine();
});

afterEach(() => {
  act(() => clearDraft());
  if (isSampleEngine(engine)) engine.sample.dispose();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  vi.restoreAllMocks();
});

describe("Settings home", () => {
  it("shows the summary and the grouped list with live values", async () => {
    renderAt("/settings");
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
    expect(await screen.findByText("Watching 252 books")).toBeTruthy();
    const lists = screen.getByRole("link", { name: /Your lists/ });
    expect(lists.getAttribute("href")).toBe("/settings/lists");
    expect(lists.textContent).toContain("3");
    const stores = screen.getByRole("link", { name: /Stores & connections/ });
    expect(stores.textContent).toContain("Kobo sign-in expired");
    expect(within(stores).getByLabelText("1 needs attention")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Deal criteria/ }).textContent).toContain("At least 30% off, under $8.00");
    expect(screen.getByRole("link", { name: /Region/ }).textContent).toContain("United States");
    expect(screen.getByRole("link", { name: /^Runs.+/ }).getAttribute("href")).toBe("/runs");
  });

  it("switches the theme override", async () => {
    renderAt("/settings");
    fireEvent.click(await screen.findByRole("radio", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("dogear.theme")).toBe("dark");
    fireEvent.click(screen.getByRole("radio", { name: "System" }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("shows a loading state, then an error with a working retry", async () => {
    let fail: (e: Error) => void = () => {};
    let calls = 0;
    const broken = Object.create(engine) as EngineApi;
    broken.getSettings = () => {
      calls++;
      return calls === 1 ? new Promise((_, reject) => (fail = reject)) : engine.getSettings();
    };
    renderAt("/settings", broken);
    expect(await screen.findByRole("status", { name: "Loading settings" })).toBeTruthy();
    act(() => fail(new Error("db")));
    expect(await screen.findByText("We couldn't load your settings.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Watching 252 books")).toBeTruthy();
  });

  it("sends unknown sub-paths back to the Settings home", async () => {
    renderAt("/settings/nope");
    await screen.findByText("Watching 252 books");
    expect(path).toBe("/settings");
  });
});

describe("Stores & connections", () => {
  it("shows each store's state, the relay note and Chirp's sign-in-free tracking", async () => {
    renderAt("/settings/stores");
    const amazon = await screen.findByRole("region", { name: "Amazon" });
    expect(within(amazon).getByText("Connected")).toBeTruthy();
    expect(within(amazon).getByText(/Keep both on\./)).toBeTruthy();
    const kobo = screen.getByRole("region", { name: "Kobo" });
    expect(within(kobo).getByText("Sign-in expired")).toBeTruthy();
    expect(within(kobo).getByRole("button", { name: "Reconnect" })).toBeTruthy();
    const chirp = screen.getByRole("region", { name: "Chirp" });
    expect(within(chirp).getByText("Not connected")).toBeTruthy();
    expect(within(chirp).getByText("We can’t see what you already own on Chirp.")).toBeTruthy();
    expect(within(chirp).getByText("Sign in to bring in your Chirp wishlist (only books on sale right now).")).toBeTruthy();
    expect(screen.getByText(/Your sign-ins are stored on this device\./)).toBeTruthy();
  });

  it("opens a store's sign-in straight from a link (?connect=), and closing it leaves the page clean", async () => {
    renderAt("/settings/stores?connect=kobo");
    const sheet = await screen.findByRole("dialog", { name: "Connect Kobo" });
    expect(path).toBe("/settings/stores");
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("region", { name: "Kobo" })).toBeTruthy();
  });

  it("holds changes behind the unsaved bar until Save, and Discard puts them back", async () => {
    const save = vi.spyOn(engine, "saveStructuralSettings");
    renderAt("/settings/stores");
    const toggle = await screen.findByRole("switch", { name: "Kobo audiobooks" });
    fireEvent.click(toggle);
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(bar.textContent).toContain("1 unsaved change");
    expect(screen.getByText("Unsaved")).toBeTruthy();

    fireEvent.click(within(bar).getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Kobo audiobooks" }).getAttribute("aria-checked")).toBe("true");
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("switch", { name: "Kobo audiobooks" }));
    expect(screen.getByText("Off · saving deletes its price history")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Save" }));
    // Turning a store off deletes its price history: the sheet names it before anything is saved.
    const dialog = await screen.findByRole("dialog", { name: "Before you save" });
    expect(dialog.textContent).toContain("Kobo audiobooks’ price history will be deleted.");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].trackedRetailers).not.toContain("kobo_audiobook");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull());
    expect((await engine.getSettings()).trackedRetailers).not.toContain("kobo_audiobook");
  });

  it("keeps the draft when leaving Settings and coming back", async () => {
    const { unmount } = renderAt("/settings/stores");
    fireEvent.click(await screen.findByRole("switch", { name: "Kindle" }));
    unmount();
    renderAt("/settings");
    expect((await screen.findByRole("link", { name: /Stores & connections/ })).textContent).toContain("Unsaved changes");
  });

  it("requires every membership question to be answered before Save", async () => {
    await engine.updateSettings({ memberships: { kindleUnlimited: null } });
    const update = vi.spyOn(engine, "updateSettings");
    renderAt("/settings/stores");
    const question = await screen.findByRole("radiogroup", { name: "Are you an active Kindle Unlimited member?" });
    expect(within(question).getByRole("radio", { name: "Yes" }).getAttribute("aria-checked")).toBe("false");
    expect(within(question).getByRole("radio", { name: "No" }).getAttribute("aria-checked")).toBe("false");

    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Are you an active Audible Plus member?" })).getByRole("radio", { name: "Yes" }));
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(bar.textContent).toContain("Answer 1 question to save");
    expect((within(bar).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(question).getByRole("radio", { name: "Yes" }));
    expect((within(bar).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(bar).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ memberships: { audiblePlus: true, kindleUnlimited: true } }));
    expect(await screen.findByText("Yes: books in Kindle Unlimited won't show as deals.")).toBeTruthy();
  });

  it("moves between Yes and No with the arrow keys", async () => {
    await engine.updateSettings({ memberships: { kindleUnlimited: null } });
    renderAt("/settings/stores");
    const question = await screen.findByRole("radiogroup", { name: "Are you an active Kindle Unlimited member?" });
    const [yes, no] = within(question).getAllByRole("radio");
    expect(yes.tabIndex).toBe(0);
    expect(no.tabIndex).toBe(-1);
    fireEvent.keyDown(yes, { key: "ArrowRight" });
    expect(no.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(no);
  });

  it("keeps the draft and says so when a save fails", async () => {
    vi.spyOn(engine, "updateSettings").mockRejectedValue(new Error("db"));
    renderAt("/settings/stores");
    fireEvent.click(within(await screen.findByRole("radiogroup", { name: "Are you an active Audible Plus member?" })).getByRole("radio", { name: "Yes" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("We couldn't save your changes. They're still here; try again.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Unsaved changes" }).textContent).toContain("1 unsaved change");
  });

  it("asks before following a link out of Settings with unsaved changes", async () => {
    renderAt("/settings/stores");
    fireEvent.click(await screen.findByRole("switch", { name: "Kindle" }));
    fireEvent.click(screen.getAllByRole("link", { name: /Deals/ })[0]);
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(dialog.textContent).toContain("Kindle turned off");
    expect(path).toBe("/settings/stores");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(path).toBe("/settings/stores");
    fireEvent.click(screen.getAllByRole("link", { name: /Deals/ })[0]);
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Leave without saving?" })).getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(path).toBe("/deals"));
  });

  it("disconnects Amazon after saying it removes the device from the Amazon account", async () => {
    const disconnect = vi.spyOn(engine, "disconnect");
    renderAt("/settings/stores");
    const amazon = await screen.findByRole("region", { name: "Amazon" });
    fireEvent.click(within(amazon).getByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("dialog", { name: "Disconnect Amazon?" });
    expect(dialog.textContent).toContain("We'll also remove Dog-Ear Deals from your Amazon devices if Amazon lets us");
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect Amazon" }));
    await waitFor(() => expect(disconnect).toHaveBeenCalledWith("amazon"));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Amazon" })).getByText("Not connected")).toBeTruthy());
  });

  it("says so when a disconnect fails, and keeps the sheet open", async () => {
    vi.spyOn(engine, "disconnect").mockRejectedValue(new Error("network"));
    renderAt("/settings/stores");
    fireEvent.click(within(await screen.findByRole("region", { name: "Libro.fm" })).getByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("dialog", { name: "Disconnect Libro.fm?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect Libro.fm" }));
    expect(await screen.findByText("We couldn't disconnect Libro.fm. Try again.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Disconnect Libro.fm?" })).toBeTruthy();
  });

  it("can still disconnect a store the region doesn't sell", async () => {
    await engine.saveStructuralSettings({ region: "uk" });
    engine.sample.setConnectionState("chirp", "connected");
    renderAt("/settings/stores");
    const chirp = await screen.findByRole("region", { name: "Chirp" });
    expect(within(chirp).getByText("Chirp only sells in the US and Canada.")).toBeTruthy();
    await waitFor(() => expect(within(chirp).getByRole("button", { name: "Disconnect" })).toBeTruthy());
  });

  it("signs in to Libro.fm with setup's sheet, showing the store's error first", async () => {
    engine.sample.setConnectionState("librofm", "disconnected");
    renderAt("/settings/stores");
    const libro = await screen.findByRole("region", { name: "Libro.fm" });
    await waitFor(() => expect(within(libro).getByText("Not connected")).toBeTruthy());
    fireEvent.click(within(libro).getByRole("button", { name: "Connect" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign in to Libro.fm" });
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "sam@example.com" } });
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in to Libro.fm" }));
    expect(await within(dialog).findByText("Libro.fm didn’t recognise that email and password.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "right" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in to Libro.fm" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Libro.fm" })).getByText("Connected")).toBeTruthy());
  });

  it("reconnects Kobo with a sign-in link and finishes when Kobo confirms", async () => {
    renderAt("/settings/stores");
    const kobo = await screen.findByRole("region", { name: "Kobo" });
    fireEvent.click(within(kobo).getByRole("button", { name: "Reconnect" }));
    const dialog = await screen.findByRole("dialog", { name: "Connect Kobo" });
    fireEvent.click(await within(dialog).findByRole("link", { name: /Sign in to Kobo/ }));
    expect(within(dialog).getByText("Waiting for Kobo…")).toBeTruthy();
    // The sample engine confirms the code by itself after a few (sped-up) seconds.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 4000 });
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Kobo" })).getByText("Connected")).toBeTruthy(), { timeout: 2500 });
  });
});

describe("Deal criteria", () => {
  it("validates the price inline and keeps the last limit", async () => {
    renderAt("/settings/criteria");
    const price = await screen.findByLabelText("Maximum price");
    fireEvent.change(price, { target: { value: "0" } });
    expect(screen.getByRole("alert").textContent).toContain("Enter a whole price between $1 and $500.");
    expect(screen.getByRole("alert").textContent).toContain("Your last limit, $8, still applies until then.");
    expect(price.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Fix the price to save it.")).toBeTruthy();
    for (const bad of ["abc", "7.50", "501"]) {
      fireEvent.change(price, { target: { value: bad } });
      expect(screen.getByRole("alert")).toBeTruthy();
    }
  });

  it("saves as you go: the discount even while the price is invalid, then both", async () => {
    const update = vi.spyOn(engine, "updateSettings");
    renderAt("/settings/criteria");
    const price = await screen.findByLabelText("Maximum price");
    fireEvent.change(price, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "50%" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ criteria: { minDiscountPct: 50, maxPrice: { amount: 800, currency: "USD" } } }), { timeout: 2000 });
    expect(await screen.findByText("Discount saved. Fix the price to save it too.")).toBeTruthy();
    expect(await screen.findByText("Saved · deals at least 50% off")).toBeTruthy();

    fireEvent.change(price, { target: { value: "12" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ criteria: { minDiscountPct: 50, maxPrice: { amount: 1200, currency: "USD" } } }), { timeout: 2000 });
    expect((await engine.getSettings()).criteria.maxPrice.amount).toBe(1200);
  });

  it("offers Try again when a save fails, and doesn't hang on 'Saving in a moment'", async () => {
    const real = engine.updateSettings.bind(engine);
    const update = vi.spyOn(engine, "updateSettings").mockRejectedValueOnce(new Error("db"));
    renderAt("/settings/criteria");
    fireEvent.click(await screen.findByRole("button", { name: "50%" }));
    expect(await screen.findByText(/Didn't save\./, {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByText("We couldn't save your criteria.")).toBeTruthy();
    expect(screen.queryByText("Saving in a moment…")).toBeNull();
    update.mockImplementation(real);
    fireEvent.click(within(screen.getByText(/Didn't save\./).closest("p")!).getByRole("button", { name: "Try again" }));
    await waitFor(async () => expect((await engine.getSettings()).criteria.minDiscountPct).toBe(50));
    expect(await screen.findByText("Saved. Changes save as you go.")).toBeTruthy();
  });

  it("reads the engine's refusal by its code, and never shows the engine's message", async () => {
    vi.spyOn(engine, "updateSettings").mockRejectedValue(engineError("invalid_criteria", "Pick a discount between 5% and 95%."));
    renderAt("/settings/criteria");
    fireEvent.click(await screen.findByRole("button", { name: "50%" }));
    expect(await screen.findByText("Not saved. Try a different discount or price.", {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByText("We couldn't save your criteria.")).toBeNull();
    expect(document.body.textContent).not.toMatch(/invalid_criteria|between 5% and 95%/);
  });

  it("maps a refused value to its field, in the UI's own words", () => {
    expect(criteriaFieldErrors({ minDiscountPct: 2, maxPrice: { amount: 800, currency: "USD" } }, "us")).toEqual({
      minDiscountPct: "Pick a discount between 5% and 95%.",
    });
    expect(criteriaFieldErrors({ minDiscountPct: 30, maxPrice: { amount: 0, currency: "USD" } }, "us")).toEqual({
      maxPrice: "Pick a price from $1 to $500.",
    });
    expect(criteriaFieldErrors({ minDiscountPct: 30, maxPrice: { amount: 800, currency: "USD" } }, "us")).toEqual({});
  });

  it("undoes a save from the toast, with one save each way", async () => {
    const update = vi.spyOn(engine, "updateSettings");
    renderAt("/settings/criteria");
    fireEvent.click(await screen.findByRole("button", { name: "70%" }));
    const undo = await screen.findByRole("button", { name: "Undo" }, { timeout: 2000 });
    fireEvent.click(undo);
    await waitFor(async () => expect((await engine.getSettings()).criteria.minDiscountPct).toBe(30));
    expect(screen.getByRole("group", { name: "Minimum discount" }).textContent).toContain("30%");
    await new Promise((r) => setTimeout(r, 900));
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("follows the region's currency", async () => {
    await engine.saveStructuralSettings({ region: "uk" });
    renderAt("/settings/criteria");
    expect(await screen.findByText("in £ · your region")).toBeTruthy();
    expect(screen.getByText("GBP")).toBeTruthy();
  });
});

describe("Region", () => {
  it("explains unavailable stores and the Amazon reconnect before saving", async () => {
    const save = vi.spyOn(engine, "saveStructuralSettings");
    renderAt("/settings/region");
    fireEvent.click(await screen.findByRole("radio", { name: /Brazil/ }));
    expect(await screen.findByText("You'll need to reconnect Amazon.")).toBeTruthy();
    expect(screen.getByText("Amazon sign-in isn't available in Brazil yet.")).toBeTruthy();
    expect(screen.getByText("Chirp only sells in the US and Canada.")).toBeTruthy();
    expect(screen.getByText("Libro.fm only sells in the US, Canada, the UK and Australia.")).toBeTruthy();

    fireEvent.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "Before you save" });
    expect(dialog.textContent).toContain("You'll need to reconnect Amazon");
    expect(dialog.textContent).toContain("We'll stop checking Audible, Kindle, Chirp and Libro.fm");
    expect(dialog.textContent).toContain("Kindle’s price history will be deleted.");
    expect(dialog.textContent).toContain("We'll also remove Dog-Ear Deals from your Amazon devices if Amazon lets us.");
    expect(dialog.textContent).toContain("Prices you've already collected stay in each book's history.");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ region: "br" }));
    const after = await engine.getSettings();
    expect(after.region).toBe("br");
    expect(after.criteria.maxPrice.currency).toBe("BRL");
    expect((await engine.listConnections()).find((c) => c.provider === "amazon")?.state).toBe("disconnected");
  });

  it("waits for a running check to stop before saving a region change", async () => {
    const save = vi.spyOn(engine, "saveStructuralSettings");
    const cancel = vi.spyOn(engine, "cancelJob").mockResolvedValue();
    vi.spyOn(engine, "getJob").mockResolvedValue({ id: "j1", kind: "check", runId: 1, startedAt: 0, status: "running", retailers: [] } as never);
    renderAt("/settings/region");
    fireEvent.click(await screen.findByRole("radio", { name: /Canada/ }));
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(await within(bar).findByText("A check is running. Stop it first.")).toBeTruthy();
    expect(within(bar).queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(save).not.toHaveBeenCalled();
  });

  it("moves through regions with the arrow keys", async () => {
    renderAt("/settings/region");
    const us = await screen.findByRole("radio", { name: /United States/ });
    expect(us.tabIndex).toBe(0);
    fireEvent.keyDown(us, { key: "ArrowDown" });
    const next = document.activeElement as HTMLElement;
    expect(next.getAttribute("role")).toBe("radio");
    expect(next.getAttribute("aria-checked")).toBe("true");
    expect(next).not.toBe(us);
  });

  it("offers Try again when the preview fails", async () => {
    const preview = vi.spyOn(engine, "previewStructuralChange").mockRejectedValueOnce(new Error("db"));
    renderAt("/settings/region");
    fireEvent.click(await screen.findByRole("radio", { name: /Canada/ }));
    expect(await screen.findByText(/We couldn't check what this change does\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Prices switch to Canadian dollars/)).toBeTruthy();
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it("drops the draft when the saved region is picked again", async () => {
    renderAt("/settings/region");
    fireEvent.click(await screen.findByRole("radio", { name: /Canada/ }));
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /United States/ }));
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
  });
});

describe("Data", () => {
  it("previews a backup before importing it and says sign-ins aren't included", async () => {
    const { blob, filename } = await engine.exportBackup();
    const file = new File([blob], filename, { type: "application/json" });
    const restore = vi.spyOn(engine, "restoreBackup");
    renderAt("/settings/data");
    expect(await screen.findByText("Backups leave out your sign-ins. After importing on a new device, reconnect your stores.")).toBeTruthy();
    fireEvent.change(screen.getByTestId("backup-file"), { target: { files: [file] } });
    const dialog = await screen.findByRole("dialog", { name: "Replace everything with this backup?" });
    expect(dialog.textContent).toContain("Backups never include store sign-ins.");
    expect(within(dialog).getByRole("list", { name: "In this backup" }).textContent).toContain("3lists");
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace everything" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith(file));
    expect(await screen.findByText("Backup imported. Reconnect your stores to check prices.")).toBeTruthy();
  });

  it("rejects a file that isn't a backup", async () => {
    renderAt("/settings/data");
    const file = new File(["title,author\nA,B"], "list.csv", { type: "text/csv" });
    fireEvent.change(await screen.findByTestId("backup-file"), { target: { files: [file] } });
    expect(await screen.findByText("That file isn't a Dog-Ear Deals backup.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("deletes everything only after typing DELETE", async () => {
    const del = vi.spyOn(engine, "deleteAllData");
    renderAt("/settings/data");
    fireEvent.click(await screen.findByRole("button", { name: "Delete all data…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete all data?" });
    expect(dialog.textContent).toContain("It can't be undone.");
    const confirm = within(dialog).getByRole("button", { name: "Delete everything" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), { target: { value: "delete" } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(path).not.toBe("/settings/data"));
  });

  it("forgets this device's own reminders too, keeping only the theme", async () => {
    localStorage.setItem("dogear.theme", "dark");
    localStorage.setItem("dogear.setupChecklist.hidden", "1");
    localStorage.setItem("dogear.installNudge.dismissed", "1");
    localStorage.setItem("dogear.setup.later", "kobo");
    localStorage.setItem("dogear.share.origin", JSON.stringify({ from: "settings", at: Date.now() }));
    sessionStorage.setItem("dogear.setup.amazonUrl", "https://www.amazon.com/x");
    renderAt("/settings/data");
    fireEvent.click(await screen.findByRole("button", { name: "Delete all data…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete all data?" });
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete everything" }));
    await waitFor(() => expect(localStorage.getItem("dogear.setupChecklist.hidden")).toBeNull());
    expect(localStorage.getItem("dogear.installNudge.dismissed")).toBeNull();
    expect(localStorage.getItem("dogear.setup.later")).toBeNull();
    expect(localStorage.getItem("dogear.share.origin")).toBeNull();
    expect(sessionStorage.getItem("dogear.setup.amazonUrl")).toBeNull();
    expect(localStorage.getItem("dogear.theme")).toBe("dark");
    localStorage.removeItem("dogear.theme");
  });

  it("forgets this device's own reminders after a backup is imported", async () => {
    const { blob, filename } = await engine.exportBackup();
    const file = new File([blob], filename, { type: "application/json" });
    localStorage.setItem("dogear.setupChecklist.hidden", "1");
    renderAt("/settings/data");
    fireEvent.change(await screen.findByTestId("backup-file"), { target: { files: [file] } });
    const dialog = await screen.findByRole("dialog", { name: "Replace everything with this backup?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace everything" }));
    expect(await screen.findByText("Backup imported. Reconnect your stores to check prices.")).toBeTruthy();
    expect(localStorage.getItem("dogear.setupChecklist.hidden")).toBeNull();
  });

  it("deletes once however many times Enter is pressed", async () => {
    let finish: () => void = () => {};
    const del = vi.spyOn(engine, "deleteAllData").mockImplementation(() => new Promise<void>((r) => (finish = r)));
    renderAt("/settings/data");
    fireEvent.click(await screen.findByRole("button", { name: "Delete all data…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete all data?" });
    const field = within(dialog).getByLabelText("Type DELETE to confirm");
    fireEvent.change(field, { target: { value: "DELETE" } });
    const form = field.closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(del).toHaveBeenCalledTimes(1);
    expect((field as HTMLInputElement).disabled).toBe(true);
    await act(async () => finish());
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("says so when delete fails", async () => {
    vi.spyOn(engine, "deleteAllData").mockRejectedValue(new Error("db"));
    renderAt("/settings/data");
    fireEvent.click(await screen.findByRole("button", { name: "Delete all data…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete all data?" });
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete everything" }));
    expect(await within(dialog).findByText(/We couldn't delete everything/)).toBeTruthy();
    expect(path).toBe("/settings/data");
  });

  it("says the data is gone when only the sign-in key couldn't be removed (key_destroy_failed)", async () => {
    localStorage.setItem("dogear.setupChecklist.hidden", "1");
    vi.spyOn(engine, "deleteAllData").mockRejectedValue(engineError("key_destroy_failed"));
    renderAt("/settings/data");
    fireEvent.click(await screen.findByRole("button", { name: "Delete all data…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete all data?" });
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete everything" }));
    expect(await screen.findByText(/Everything was deleted, but this browser wouldn’t remove the key/)).toBeTruthy();
    expect(screen.queryByText(/We couldn't delete everything/)).toBeNull();
    await waitFor(() => expect(path).not.toBe("/settings/data"));
    expect(localStorage.getItem("dogear.setupChecklist.hidden")).toBeNull();
    // It stays until dismissed, and can be.
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByText(/Everything was deleted, but this browser wouldn’t remove the key/)).toBeNull();
  });

  it("blocks Delete and Import while a check runs, with one notice and Stop", async () => {
    vi.spyOn(engine, "getJob").mockResolvedValue({ id: "j1", kind: "check", runId: 1, startedAt: 0, status: "running", retailers: [] } as never);
    const cancel = vi.spyOn(engine, "cancelJob").mockResolvedValue();
    renderAt("/settings/data");
    expect(await screen.findByText("A check is running. Stop it to import a backup or delete data.")).toBeTruthy();
    expect(screen.queryByText(/Stop it first/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Stop check" })).toHaveLength(1);
    expect((screen.getByRole("button", { name: "Delete all data…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Import backup/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Stop check" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  });

  it("tells the truth when a restore fails", async () => {
    const { blob, filename } = await engine.exportBackup();
    const file = new File([blob], filename, { type: "application/json" });
    const restore = vi.spyOn(engine, "restoreBackup").mockRejectedValueOnce(new Error("db"));
    renderAt("/settings/data");
    fireEvent.change(await screen.findByTestId("backup-file"), { target: { files: [file] } });
    let dialog = await screen.findByRole("dialog", { name: "Replace everything with this backup?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace everything" }));
    expect(await within(dialog).findByText("We couldn't import that backup. Nothing on this device was changed.")).toBeTruthy();

    // Cancel clears the error for the next file.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A restore that removed the Amazon sign-in before failing says so.
    restore.mockImplementationOnce(async () => {
      await engine.disconnect("amazon");
      throw new Error("db");
    });
    fireEvent.change(screen.getByTestId("backup-file"), { target: { files: [file] } });
    dialog = await screen.findByRole("dialog", { name: "Replace everything with this backup?" });
    expect(within(dialog).queryByRole("alert")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace everything" }));
    expect(
      await within(dialog).findByText(
        "We couldn't import that backup. Your lists, deals and settings weren't changed, but Amazon was disconnected. Reconnect in Stores & connections.",
      ),
    ).toBeTruthy();
  });

  it.each([
    ["busy", "A check started, so nothing was imported. Stop it or wait for it to finish, then try again."],
    ["not_backup", "That file isn't a Dog-Ear Deals backup."],
    ["newer_version", "That backup comes from a newer version of Dog-Ear Deals. Reload this page to update, then try again."],
    ["corrupt", "That backup is damaged, so it can't be read."],
  ] as const)("words a restore that fails with %s", async (code, copy) => {
    const { blob, filename } = await engine.exportBackup();
    vi.spyOn(engine, "restoreBackup").mockRejectedValueOnce(engineError(code));
    renderAt("/settings/data");
    fireEvent.change(await screen.findByTestId("backup-file"), { target: { files: [new File([blob], filename)] } });
    const dialog = await screen.findByRole("dialog", { name: "Replace everything with this backup?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace everything" }));
    expect(await within(dialog).findByText(copy)).toBeTruthy();
  });

  it.each([
    ["newer_version", "That backup comes from a newer version of Dog-Ear Deals. Reload this page to update, then try again."],
    ["corrupt", "That backup is damaged, so it can't be read."],
  ] as const)("explains a %s backup", async (error, copy) => {
    vi.spyOn(engine, "previewBackup").mockResolvedValue({ ok: false, error });
    renderAt("/settings/data");
    fireEvent.change(await screen.findByTestId("backup-file"), { target: { files: [new File(["{}"], "b.json")] } });
    expect(await screen.findByText(copy)).toBeTruthy();
  });

  it("reports when the browser keeps data only in memory", async () => {
    vi.spyOn(engine, "storageInfo").mockResolvedValue({ driver: "memory", usageBytes: null, quotaBytes: null });
    renderAt("/settings/data");
    expect(await screen.findByText("Not saved on this device")).toBeTruthy();
  });
});

describe("About", () => {
  it("shows the version, relay version, rates date and source link", async () => {
    renderAt("/settings/about");
    expect(await screen.findByText("1.0.3")).toBeTruthy();
    expect(screen.getByText("v1")).toBeTruthy();
    const source = screen.getByRole("link", { name: /Dog-Ear Deals on GitHub/ });
    expect(source.getAttribute("href")).toBe("https://github.com/WillNye/dog-ear-deals");
    expect(document.body.textContent).not.toMatch(/proxy|token|OPFS|WASM/i);
  });

  it("links to the privacy page", async () => {
    renderAt("/settings/about");
    fireEvent.click(await screen.findByRole("link", { name: /Privacy/ }));
    expect(await screen.findByRole("heading", { name: "Privacy" })).toBeTruthy();
    expect(screen.getByText("Your lists, deals and sign-ins stay in this browser.")).toBeTruthy();
    expect(path).toBe("/settings/about/privacy");
    expect(document.body.textContent).not.toMatch(/proxy|token|OPFS|WASM/i);
  });
});
