import { render, screen } from "@testing-library/react";
import { lazy } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listenForStaleChunks, Load } from "./LoadBoundary";

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("a screen whose code can't load", () => {
  it("shows the couldn't-start card with Reload, not an empty page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const Broken = lazy(() => Promise.reject(new Error("Failed to fetch dynamically imported module")));
    render(
      <main>
        <Load>
          <Broken />
        </Load>
      </main>,
    );
    expect(await screen.findByText("Dog-Ear Deals couldn’t start.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });
});

describe("listenForStaleChunks", () => {
  const preloadError = () => new Event("vite:preloadError", { cancelable: true });

  it("reloads once when a new version's code is missing, and never loops", () => {
    let now = 1_000_000;
    const reload = vi.fn();
    const stop = listenForStaleChunks(reload, () => now);
    const first = preloadError();
    window.dispatchEvent(first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(first.defaultPrevented).toBe(true);
    // The reloaded page fails again straight away: no second reload; the error reaches the Reload card instead.
    now += 5_000;
    const again = preloadError();
    window.dispatchEvent(again);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(again.defaultPrevented).toBe(false);
    // A later deploy, much later, may reload again.
    now += 10 * 60_000;
    window.dispatchEvent(preloadError());
    expect(reload).toHaveBeenCalledTimes(2);
    stop();
    window.dispatchEvent(preloadError());
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
