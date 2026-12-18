import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { DealCard, DisplayPrice } from "../../../engine/api";
import { DealRow } from "./DealRow";

const usd = (amount: number): DisplayPrice => ({
  charged: { amount, currency: "USD" }, display: { amount, currency: "USD" }, converted: false, unconvertible: false, ratesDate: null,
});
const toGbp = (usdAmount: number, gbp: number): DisplayPrice => ({
  charged: { amount: usdAmount, currency: "USD" }, display: { amount: gbp, currency: "GBP" }, converted: true, unconvertible: false,
  ratesDate: "2026-12-10",
});
const noRate = (amount: number): DisplayPrice => ({
  charged: { amount, currency: "CAD" }, display: { amount, currency: "CAD" }, converted: false, unconvertible: true, ratesDate: null,
});

function deal(best: Partial<DealCard["best"]>, others: DealCard["others"] = []): DealCard {
  return {
    title: "The Long Light", authors: "Mara Ellison", format: "audiobook", imageUrl: null,
    best: {
      observation: { retailer: "librofm", productUrl: "https://libro.fm/x" },
      price: usd(499), list: usd(1799), discountPct: 72, qualifies: true, foundAt: 0, ...best,
    },
    others,
  } as unknown as DealCard;
}

const show = (d: DealCard, region: "us" | "uk" = "us") =>
  render(
    <MemoryRouter>
      <ul>
        <DealRow deal={d} region={region} />
      </ul>
    </MemoryRouter>,
  ).container;

describe("setup's deal row renders a deal as Deals does", () => {
  it("links only to the store's own https pages", () => {
    expect(show(deal({})).querySelector('a[href="https://libro.fm/x"]')).not.toBeNull();
    for (const productUrl of ["javascript:alert(1)", "http://libro.fm/x", "https://libro.fm.evil.example/x"]) {
      const best = { observation: { retailer: "librofm", productUrl } } as unknown as Partial<DealCard["best"]>;
      expect(show(deal(best)).querySelector("a")).toBeNull();
    }
  });

  it("shows no struck price or discount when the store gave no list price", () => {
    const el = show(deal({ list: usd(0), discountPct: 0 }));
    expect(el.querySelector("s")).toBeNull();
    expect(el.textContent).not.toContain("$0.00");
    expect(el.textContent).not.toContain("% off");
  });

  it("keeps the ≈ on a converted 'also' price", () => {
    const other = { ...deal({}).best, observation: { retailer: "kobo_audiobook", productUrl: null }, price: toGbp(299, 236) };
    const el = show(deal({ price: toGbp(499, 394), list: toGbp(1799, 1420) }, [other as DealCard["others"][number]]), "uk");
    expect(el.textContent).toMatch(/also: Kobo.*≈ £2\.36/);
  });

  it("flags a price with no exchange rate", () => {
    const el = show(deal({ price: noRate(899), list: noRate(1999), discountPct: 55 }));
    expect(el.textContent).toContain("In CAD · no exchange rate yet");
  });
});
