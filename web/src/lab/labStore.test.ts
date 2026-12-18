import { beforeEach, describe, expect, it } from "vitest";
import { LAB_STORE_KEY, exportResults, forgetEverything, loadLab, saveLab, takePendingAmazon } from "./labStore";

beforeEach(() => localStorage.clear());

describe("labStore", () => {
  it("starts empty and survives garbage in storage", () => {
    expect(loadLab()).toEqual({ tokens: {}, results: [] });
    localStorage.setItem(LAB_STORE_KEY, "{not json");
    expect(loadLab()).toEqual({ tokens: {}, results: [] });
  });

  it("round-trips and forgets", () => {
    saveLab({ tokens: { librofm: { accessToken: "t" } }, results: [] });
    expect(loadLab().tokens.librofm).toEqual({ accessToken: "t" });
    forgetEverything();
    expect(localStorage.getItem(LAB_STORE_KEY)).toBeNull();
  });

  it("takePendingAmazon expires after 15 minutes and clears the entry", () => {
    const pending = { verifier: "v", serial: "s", locale: "us" as const, startedAt: 0 };
    saveLab({ pendingAmazon: pending, tokens: {}, results: [] });
    expect(takePendingAmazon(15 * 60 * 1000)).toEqual({ pending, expired: false });
    expect(takePendingAmazon(15 * 60 * 1000 + 1)).toEqual({ expired: true });
    expect(loadLab().pendingAmazon).toBeUndefined();
    expect(takePendingAmazon(0)).toEqual({ expired: false });
  });

  it("exportResults includes results and the user agent only", () => {
    const state = {
      pendingAmazon: { verifier: "VER", serial: "SER", locale: "us" as const, startedAt: 0 },
      tokens: { chirp: { token: "TOK" } },
      results: [{ op: "chirp.library", at: "2026-12-11T00:00:00.000Z", elapsedMs: 5, status: "done", items: 3 }],
    };
    const out = JSON.parse(exportResults(state, "UA/1")) as Record<string, unknown>;
    expect(Object.keys(out).sort()).toEqual(["exportedAt", "results", "userAgent"]);
    expect(out.userAgent).toBe("UA/1");
    expect(JSON.stringify(out)).not.toMatch(/VER|SER"|TOK/);
  });
});
