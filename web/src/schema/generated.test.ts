import { describe, expect, it } from "vitest";
import type { StreamLine } from "./generated";

function providerOf(line: StreamLine): string | null {
  // Compiled by `typecheck`: narrowing on the literal `type` must expose variant-specific wire-format fields.
  if (line.type === "tokens") {
    return line.provider;
  }
  if (line.type === "done") {
    return line.retryAfterMs === undefined ? null : String(line.retryAfterMs);
  }
  return null;
}

describe("generated StreamLine", () => {
  it("narrows on type", () => {
    expect(providerOf({ type: "tokens", provider: "kobo", tokens: {} })).toBe("kobo");
    expect(providerOf({ type: "done", retryAfterMs: 5 })).toBe("5");
    expect(providerOf({ type: "done" })).toBeNull();
  });
});
