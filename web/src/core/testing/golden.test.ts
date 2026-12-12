// @vitest-environment node
import { describe, expect, it } from "vitest";
import { closeTo, goldenPath, parseGolden, readGolden } from "./golden";

const file = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    name: "unidecode", version: 1, source: { repo: "r", commit: "c", function: "f" },
    cases: [{ id: "a-1", args: ["x"], expected: "x" }], ...over,
  });

describe("golden loader", () => {
  it("resolves the vector path", () => {
    expect(goldenPath("unidecode").pathname.endsWith("/tools/golden/vectors/unidecode.json")).toBe(true);
  });
  it("reports a missing file", () => {
    expect(() => readGolden("levenshtein_ratio", new URL("file:///nonexistent/x.json")))
      .toThrow("golden vector file missing: tools/golden/vectors/levenshtein_ratio.json");
  });
  it("accepts a valid file", () => {
    expect(parseGolden("unidecode", file()).cases).toHaveLength(1);
  });
  it("rejects bad files naming the field", () => {
    expect(() => parseGolden("unidecode", file({ name: "normalize_title" }))).toThrow(/name/);
    expect(() => parseGolden("unidecode", file({ version: 2 }))).toThrow(/version/);
    expect(() => parseGolden("unidecode", file({ cases: [] }))).toThrow(/cases/);
    const dup = { id: "a", args: [], expected: 1 };
    expect(() => parseGolden("unidecode", file({ cases: [dup, dup] }))).toThrow(/duplicate id/);
    expect(() => parseGolden("unidecode", file({ cases: [{ id: "Bad_Id", args: [], expected: 1 }] }))).toThrow(/id .* kebab-case/);
  });
  it("closeTo uses 1e-9", () => {
    expect(closeTo(0.1 + 0.2, 0.3)).toBe(true);
    expect(closeTo(0.8, 0.8 + 2e-9)).toBe(false);
  });
});
