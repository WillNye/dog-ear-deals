import { afterEach, describe, expect, it } from "vitest";
import { clearLocalUiState } from "./localState";

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("clearLocalUiState", () => {
  it("clears the UI's own keys, keeping the theme and the sample engine's saved data (the engine manages that)", async () => {
    localStorage.setItem("dogear.theme", "dark");
    localStorage.setItem("dogear.sample.v1", "{}");
    localStorage.setItem("dogear.setupChecklist.hidden", "1");
    localStorage.setItem("dogear.lastBackupAt", "1");
    localStorage.setItem("someone.else", "x");
    sessionStorage.setItem("dogear.setup.amazonUrl", "https://www.amazon.com/x");
    await clearLocalUiState();
    expect(localStorage.getItem("dogear.theme")).toBe("dark");
    expect(localStorage.getItem("dogear.sample.v1")).toBe("{}");
    expect(localStorage.getItem("someone.else")).toBe("x");
    expect(localStorage.getItem("dogear.setupChecklist.hidden")).toBeNull();
    expect(localStorage.getItem("dogear.lastBackupAt")).toBeNull();
    expect(sessionStorage.getItem("dogear.setup.amazonUrl")).toBeNull();
  });
});
