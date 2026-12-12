import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineApi } from "../../../engine/api";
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
    fireEvent.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Save" }));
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
    const question = await screen.findByRole("radiogroup", { name: "Kindle Unlimited?" });
    expect(within(question).getByRole("radio", { name: "Yes" }).getAttribute("aria-checked")).toBe("false");
    expect(within(question).getByRole("radio", { name: "No" }).getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByRole("switch", { name: "Kobo audiobooks" }));
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(bar.textContent).toContain("Answer 1 question to save");
    expect((within(bar).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(question).getByRole("radio", { name: "Yes" }));
    expect((within(bar).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(bar).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ memberships: { kindleUnlimited: true } }));
  });

  it("disconnects Amazon after saying it removes the device from the Amazon account", async () => {
    const disconnect = vi.spyOn(engine, "disconnect");
    renderAt("/settings/stores");
    const amazon = await screen.findByRole("region", { name: "Amazon" });
    fireEvent.click(within(amazon).getByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("dialog", { name: "Disconnect Amazon?" });
    expect(dialog.textContent).toContain("remove “Audible for iPhone” from the devices on your Amazon account");
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect Amazon" }));
    await waitFor(() => expect(disconnect).toHaveBeenCalledWith("amazon"));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Amazon" })).getByText("Not connected")).toBeTruthy());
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

  it("reconnects Kobo with a code and finishes when Kobo confirms", async () => {
    renderAt("/settings/stores");
    const kobo = await screen.findByRole("region", { name: "Kobo" });
    fireEvent.click(within(kobo).getByRole("button", { name: "Reconnect" }));
    const dialog = await screen.findByRole("dialog", { name: "Connect Kobo" });
    expect(await within(dialog).findByText(/^Your code:/)).toBeTruthy();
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
    expect(screen.getByRole("alert").textContent).toContain("Enter a price above $0.00.");
    expect(screen.getByRole("alert").textContent).toContain("Your last limit, $8.00, still applies until then.");
    expect(price.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Discount saved. Fix the price to save it too.")).toBeTruthy();
    fireEvent.change(price, { target: { value: "abc" } });
    expect(screen.getByRole("alert")).toBeTruthy();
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

    fireEvent.change(price, { target: { value: "12.50" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ criteria: { minDiscountPct: 50, maxPrice: { amount: 1250, currency: "USD" } } }), { timeout: 2000 });
    expect((await engine.getSettings()).criteria.maxPrice.amount).toBe(1250);
  });

  it("undoes a save from the toast", async () => {
    renderAt("/settings/criteria");
    fireEvent.click(await screen.findByRole("button", { name: "70%" }));
    const undo = await screen.findByRole("button", { name: "Undo" }, { timeout: 2000 });
    fireEvent.click(undo);
    await waitFor(async () => expect((await engine.getSettings()).criteria.minDiscountPct).toBe(30));
    expect(screen.getByRole("group", { name: "Minimum discount" }).textContent).toContain("30%");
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
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ region: "br" }));
    const after = await engine.getSettings();
    expect(after.region).toBe("br");
    expect(after.criteria.maxPrice.currency).toBe("BRL");
    expect((await engine.listConnections()).find((c) => c.provider === "amazon")?.state).toBe("disconnected");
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
});
