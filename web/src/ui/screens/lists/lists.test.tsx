import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineApi } from "../../../engine/api";
import { ToastProvider } from "../../components";
import { EngineProvider } from "../../engine/provider";
import { createSampleEngine, sampleExportFile, type SampleEngine, type SampleFileName } from "../../engine/sample";
import type { ExportView } from "../../../engine/api";
import { ListsScreen } from ".";
import { RemovalText } from "./RemoveListSheet";

let engines: SampleEngine[] = [];
afterEach(() => {
  engines.forEach((e) => e.sample.dispose());
  engines = [];
  vi.unstubAllGlobals();
});

function sample(preset: "onboarded" | "fresh" = "onboarded") {
  const e = createSampleEngine({ storage: null, speed: 50, preset });
  engines.push(e);
  return e;
}

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function renderLists(engine: EngineApi, path = "/settings/lists") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <EngineProvider engine={engine}>
        <ToastProvider>
          <Routes>
            <Route path="/settings/lists/*" element={<ListsScreen />} />
            <Route path="*" element={<p>elsewhere</p>} />
          </Routes>
          <Where />
        </ToastProvider>
      </EngineProvider>
    </MemoryRouter>,
  );
}

const fileOf = (name: SampleFileName) => {
  const f = sampleExportFile(name);
  return new File([f.text], f.name, { type: "text/csv" });
};

function pick(input: HTMLElement, file: File) {
  fireEvent.change(input, { target: { files: [file] } });
}

const cards = () => within(screen.getByRole("list", { name: "Tracked files", hidden: true })).getAllByRole("article", { hidden: true });

describe("Your lists", () => {
  it("shows one card per tracked file with count, import stamp and overlap, linking to its books", async () => {
    renderLists(sample());
    expect(await screen.findByRole("heading", { name: "Your lists", level: 1 })).toBeTruthy();
    await waitFor(() => expect(cards()).toHaveLength(3));
    const gr = screen.getByRole("article", { name: /^Goodreads ?: show/ });
    expect(within(gr).getByText("87")).toBeTruthy();
    expect(within(gr).getByText("Imported")).toBeTruthy();
    expect(gr.textContent).toContain("12 also on another list");
    const link = within(gr).getByRole("link", { name: /^Goodreads ?: show its books in Wishlist/ });
    expect(link.getAttribute("href")).toMatch(/^\/wishlist\?origin=export:\d+$/);
    expect(screen.getByText("252 books on your TBR")).toBeTruthy();
    // Add another file sits below the last card.
    expect(screen.getByRole("button", { name: "Add another file" })).toBeTruthy();
  });

  it("adds a new card from the add sheet, even for an app that already has a list", async () => {
    renderLists(sample());
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Add another file" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a list" });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Goodreads/ }));
    expect(within(dialog).getByText("Export from Goodreads")).toBeTruthy();
    expect(within(dialog).getByText("Exclusive Shelf = to-read")).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: /Open Goodreads/ })).toBeTruthy();
    expect(within(dialog).getByText("2 lists added")).toBeTruthy();
    pick(screen.getByTestId("add-list-file"), fileOf("goodreads-newer"));
    await waitFor(() => expect(cards()).toHaveLength(4));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText(/Added Goodreads · 3 · 92 to-read/)).toBeTruthy();
  });

  it.each(["onboarded", "fresh"] as const)("opens the Add a list sheet from ?add=1 (the nothing-to-check toast), %s", async (preset) => {
    renderLists(sample(preset), "/settings/lists?add=1");
    expect(await screen.findByRole("dialog", { name: "Add a list" })).toBeTruthy();
    // The flag is dropped from the URL (replace), so it is not left behind for a later visit.
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/settings/lists"));
  });

  it("shows why a file could not be read", async () => {
    renderLists(sample());
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Add another file" }));
    await screen.findByRole("dialog", { name: "Add a list" });
    pick(screen.getByTestId("add-list-file"), new File(["name,year\nA,2001\n"], "notes.csv"));
    expect(await screen.findByText("File not recognised")).toBeTruthy();
    expect(cards()).toHaveLength(3);
  });

  it("renames a list with the pencil", async () => {
    const engine = sample();
    renderLists(engine);
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Edit StoryGraph" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit StoryGraph" });
    const input = within(dialog).getByLabelText("Name");
    fireEvent.change(input, { target: { value: "My StoryGraph" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(async () => expect((await engine.listExports()).some((l) => l.displayName === "My StoryGraph")).toBe(true));
    expect(await screen.findByRole("article", { name: /^My StoryGraph/, hidden: true })).toBeTruthy();
  });

  it("asks for a name before renaming", async () => {
    const engine = sample();
    const rename = vi.spyOn(engine, "renameExport");
    renderLists(engine);
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Edit StoryGraph" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit StoryGraph" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "   " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(await within(dialog).findByText("Give the list a name.")).toBeTruthy();
    expect(rename).not.toHaveBeenCalled();
  });

  it("refuses files that aren't a .csv, or are too big, before reading them", async () => {
    const engine = sample();
    const preview = vi.spyOn(engine, "previewExport");
    renderLists(engine);
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Add another file" }));
    await screen.findByRole("dialog", { name: "Add a list" });
    pick(screen.getByTestId("add-list-file"), new File(["%PDF"], "shelf.pdf", { type: "application/pdf" }));
    expect(await screen.findByText("That isn’t a .csv file")).toBeTruthy();
    const big = new File(["Title,Author\n"], "huge.csv", { type: "text/csv" });
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    pick(screen.getByTestId("add-list-file"), big);
    expect(await screen.findByText("That file is too big")).toBeTruthy();
    expect(preview).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(3);
  });

  it("updates a list with a newer file and shows the diff slip", async () => {
    renderLists(sample());
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Edit StoryGraph" }));
    await screen.findByRole("dialog", { name: "Edit StoryGraph" });
    pick(screen.getByTestId("update-list-file"), fileOf("storygraph-newer"));
    const slip = await screen.findByRole("dialog", { name: "StoryGraph is up to date" });
    expect(within(slip).getByText("+12")).toBeTruthy();
    expect(within(slip).getByText("−5")).toBeTruthy();
    expect(within(slip).getByText("137")).toBeTruthy();
    expect(slip.textContent).toContain("marked read, removed");
    expect(slip.textContent).toMatch(/was 142 → now 149 to-read/);
    // Only that card changed.
    await waitFor(() => expect(within(screen.getByRole("article", { name: /^StoryGraph/, hidden: true })).getByText("149")).toBeTruthy());
    expect(within(screen.getByRole("article", { name: /^Goodreads ?:/, hidden: true })).getByText("87")).toBeTruthy();
    expect(within(screen.getByRole("article", { name: /^Goodreads · book club/, hidden: true })).getByText("23")).toBeTruthy();
    fireEvent.click(within(slip).getByRole("button", { name: "See in Wishlist" }));
    expect(screen.getByTestId("where").textContent).toMatch(/^\/wishlist\?origin=export:\d+$/);
  });

  it("offers to add a file from another app as a new list instead of updating", async () => {
    renderLists(sample());
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Edit StoryGraph" }));
    await screen.findByRole("dialog", { name: "Edit StoryGraph" });
    pick(screen.getByTestId("update-list-file"), fileOf("hardcover"));
    fireEvent.click(await screen.findByRole("button", { name: "Add as a new list" }));
    await waitFor(() => expect(cards()).toHaveLength(4));
  });

  it("removes a list with the trash can, after showing the consequence", async () => {
    renderLists(sample());
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Remove Goodreads" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove Goodreads?" });
    expect(await within(dialog).findByText("87 books leave your TBR unless they’re on another list.")).toBeTruthy();
    expect(dialog.textContent).toContain("12 are, so 75 go.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove list" }));
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(await screen.findByText("Removed Goodreads · 75 books left your TBR")).toBeTruthy();
    // Focus moves to the next card (the removed card's trash button is gone).
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Goodreads · book club/));
  });

  it("moves focus to Add another file after removing the last card", async () => {
    renderLists(sample());
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Remove StoryGraph" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove StoryGraph?" });
    await within(dialog).findByText(/books leave your TBR/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove list" }));
    await waitFor(() => expect(cards()).toHaveLength(2));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add another file" })));
  });

  it("explains books that are on the list but owned, so the count matches the card", () => {
    const list = { id: 9, displayName: "Goodreads", toReadRows: 92 } as ExportView;
    render(<RemovalText list={list} preview={{ exportId: 9, leaveTbr: 75, stayViaOtherList: 12 }} />);
    expect(document.body.textContent).toContain("87 books leave your TBR unless they’re on another list. 12 are, so 75 go.");
    expect(document.body.textContent).toContain("The other 5 on this list are books you already own, so they aren’t on your TBR.");
  });

  it("shows the empty state and starts the add sheet on the picked app", async () => {
    renderLists(sample("fresh"));
    expect(await screen.findByRole("heading", { name: "No lists on file yet" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add your first list" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Hardcover/ }));
    const dialog = await screen.findByRole("dialog", { name: "Add a list" });
    expect((within(dialog).getByRole("radio", { name: /Hardcover/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("shows loading, then an error with Try again", async () => {
    const engine = sample();
    const real = engine.listExports.bind(engine);
    let fail = true;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    engine.listExports = vi.fn(async () => {
      await gate;
      if (fail) throw new Error("db");
      return real();
    });
    renderLists(engine);
    expect(screen.getByRole("status", { name: /Loading your lists/ })).toBeTruthy();
    await act(async () => release());
    expect(await screen.findByText("We couldn’t load your lists.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(cards()).toHaveLength(3));
  });

  it("adds a dropped file as a new card on desktop", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("900px"), media: q, addEventListener() {}, removeEventListener() {} }));
    renderLists(sample());
    await waitFor(() => expect(cards()).toHaveLength(3));
    const zone = screen.getByTestId("drop-zone");
    const file = fileOf("custom");
    const dataTransfer = { types: ["Files"], files: [file], dropEffect: "none" };
    fireEvent.dragEnter(zone, { dataTransfer });
    expect(zone.textContent).toContain("Drop to add a list");
    fireEvent.drop(zone, { dataTransfer });
    await waitFor(() => expect(cards()).toHaveLength(4));
    // Anything but a .csv is refused with a clear message.
    const photo = new File(["x"], "photo.png", { type: "image/png" });
    fireEvent.drop(zone, { dataTransfer: { types: ["Files"], files: [photo], dropEffect: "none" } });
    expect(await screen.findByText("Couldn’t add photo.png. That isn’t a .csv file.")).toBeTruthy();
    expect(cards()).toHaveLength(4);
    // Desktop also shows the TBR tally.
    expect(await screen.findByText("Where they come from")).toBeTruthy();
  });
});

describe("List details", () => {
  it("shows one list with rename, update, its books link and the removal preview", async () => {
    const engine = sample();
    const id = (await engine.listExports()).find((l) => l.displayName === "Goodreads")!.id;
    renderLists(engine, `/settings/lists/${id}`);
    expect(await screen.findByRole("heading", { name: "Goodreads", level: 1 })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Show these books in Wishlist/ }).getAttribute("href")).toBe(`/wishlist?origin=export:${id}`);
    expect(await screen.findByText("87 books leave your TBR unless they’re on another list.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove list…" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove Goodreads?" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Remove list" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/settings/lists"));
    // The details page is gone: focus lands on the Your lists heading.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Your lists", level: 1 })));
  });

  it("says so when the list is gone", async () => {
    renderLists(sample(), "/settings/lists/999");
    expect(await screen.findByRole("heading", { name: "Your lists", level: 1 })).toBeTruthy();
    expect(screen.getByText("That list isn’t here any more")).toBeTruthy();
  });
});
