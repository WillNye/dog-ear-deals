import { describe, expect, it } from "vitest";
import { regionGroups } from "./WelcomeStep";

describe("landing page region cards", () => {
  it("puts the euro stores with the same stores on one Europe card", () => {
    const groups = regionGroups();
    const euro = groups.filter((g) => g.currency === "EUR");
    expect(euro).toHaveLength(1);
    expect(euro[0].label).toMatch(/^Europe: /);
    expect([...euro[0].codes].sort()).toEqual(["de", "es", "fr", "it"]);
    expect(groups.flatMap((g) => g.codes)).toHaveLength(new Set(groups.flatMap((g) => g.codes)).size);
  });
});
