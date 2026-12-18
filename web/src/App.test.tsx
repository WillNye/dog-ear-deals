import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

function renderAt(hash: string) {
  window.location.hash = hash;
  return render(<App />);
}

describe("App routes", () => {
  it("sends a first visit from the home route to setup", async () => {
    renderAt("#/");
    expect(await screen.findByRole("heading", { name: /Deals on your TBR/, level: 1 })).toBeTruthy();
    expect(window.location.hash).toBe("#/setup");
  });

  it("renders Deals inside the shell", async () => {
    renderAt("#/deals");
    expect(await screen.findByRole("heading", { name: "Deals", level: 1 })).toBeTruthy();
    const navs = screen.getAllByRole("navigation", { name: "Main" });
    expect(navs).toHaveLength(2); // desktop top nav + phone tab bar (CSS shows one)
    expect(within(navs[0]).getByRole("link", { name: "Deals" }).getAttribute("aria-current")).toBe("page");
    expect(within(navs[1]).getByRole("link", { name: /Settings/ })).toBeTruthy();
    expect(screen.getAllByText("Ready to check").length).toBeGreaterThan(0);
  });

  it.each([
    ["#/wishlist", "Wishlist"],
    ["#/library", "Library"],
    ["#/runs", "Runs"],
    ["#/book/abc123", "Book details"],
    ["#/settings", "Settings"],
    ["#/settings/stores", "Settings"],
    ["#/settings/lists", "Your lists"],
    ["#/settings/lists/42", "Your lists"],
  ])("routes %s to its screen", async (hash, title) => {
    renderAt(hash);
    expect(await screen.findByRole("heading", { name: title, level: 1 })).toBeTruthy();
  });

  it("renders onboarding without the app navigation", async () => {
    renderAt("#/setup");
    expect(await screen.findByRole("heading", { name: /Deals on your TBR/, level: 1 })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("keeps the lab route", async () => {
    renderAt("#/lab");
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("serves the dev gallery", async () => {
    renderAt("#/gallery");
    expect(await screen.findByRole("heading", { name: "Component gallery" })).toBeTruthy();
  });
});
