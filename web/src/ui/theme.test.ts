import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, readThemePref, setThemePref, THEME_KEY } from "./theme";

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

describe("theme preference", () => {
  it("defaults to system and ignores junk", () => {
    expect(readThemePref()).toBe("system");
    localStorage.setItem(THEME_KEY, "purple");
    expect(readThemePref()).toBe("system");
  });

  it("stores a manual override and applies it to <html>", () => {
    setThemePref("dark");
    expect(localStorage.getItem("dogear.theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    setThemePref("system");
    expect(localStorage.getItem("dogear.theme")).toBeNull();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("applyTheme(system) leaves the choice to prefers-color-scheme", () => {
    applyTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    applyTheme("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });
});
