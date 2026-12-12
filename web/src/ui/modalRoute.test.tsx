import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { useOpenBook } from "./components/bookLink";
import { EngineProvider, type EngineApi } from "./engine/provider";
import { AppRoutes } from "./routes";

let openBook: ((key: string) => void) | null = null;
let navigate: NavigateFunction | null = null;
let path = "";
function Probe() {
  const open = useOpenBook();
  const nav = useNavigate();
  const loc = useLocation();
  useEffect(() => {
    openBook = open;
    navigate = nav;
    path = loc.pathname;
  });
  return null;
}

/** Starts cleanly; every other call fails, so screens show their error states (this file tests routing only). */
const STUB_ENGINE = {
  init: async () => ({ ready: true, driver: "memory", schemaVersion: 1, proxyDisabled: false, job: null, error: null }),
} as unknown as EngineApi;

function renderApp(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <EngineProvider engine={STUB_ENGINE}>
        <AppRoutes />
        <Probe />
      </EngineProvider>
    </MemoryRouter>,
  );
}

describe("book details route", () => {
  it("opens as a sheet over the list, keeps the list mounted, and closes with Esc", async () => {
    renderApp("/wishlist");
    const heading = await screen.findByRole("heading", { level: 1, name: "Wishlist" });
    act(() => openBook!("b1"));
    const dialog = await screen.findByRole("dialog", { name: "Book details" });
    expect(dialog.textContent).toContain("Book b1");
    expect(path).toBe("/book/b1");
    // The list underneath is the very same element: not remounted (Radix hides it from assistive tech meanwhile).
    expect(screen.getByRole("heading", { level: 1, name: "Wishlist", hidden: true })).toBe(heading);
    expect(heading.isConnected).toBe(true);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(path).toBe("/wishlist");
    expect(screen.getByRole("heading", { level: 1, name: "Wishlist" })).toBe(heading);
  });

  it("closes when going back", async () => {
    renderApp("/library");
    await screen.findByRole("heading", { level: 1, name: "Library" });
    act(() => openBook!("b2"));
    await screen.findByRole("dialog");
    act(() => navigate!(-1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeTruthy();
  });

  it("keeps the original screen underneath when another book opens from the sheet", async () => {
    renderApp("/deals");
    await screen.findByRole("heading", { level: 1, name: "Deals" });
    act(() => openBook!("b1"));
    await screen.findByRole("dialog");
    act(() => openBook!("b2"));
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("Book b2"));
    expect(screen.getByRole("heading", { level: 1, name: "Deals", hidden: true })).toBeTruthy();
  });

  it("renders full page on a direct load", async () => {
    renderApp("/book/b9");
    expect(await screen.findByRole("heading", { level: 1, name: "Book details" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Book b9")).toBeTruthy();
  });
});
