import { describe, expect, it } from "vitest";
import { BOOKS, SHELF, examplePrice, percentOff, storeReach } from "./landingBooks";

describe("landing books", () => {
  it("lists the seven real books, each with an Amazon CDN cover", () => {
    expect(SHELF.map((b) => b.title)).toEqual([
      "The Count of Monte Cristo", "Fourth Wing", "Pride and Prejudice", "Project Hail Mary",
      "A Court of Thorns and Roses", "Dungeon Crawler Carl", "The Love Hypothesis",
    ]);
    for (const b of Object.values(BOOKS)) expect(b.cover).toMatch(/^https:\/\/m\.media-amazon\.com\/images\/I\/[\w+-]+\._SY450_\.jpg$/);
  });

  it("writes example prices as x.99 in two-digit currencies and whole tens of yen", () => {
    expect(examplePrice(599, "USD")).toEqual({ amount: 599, currency: "USD" });
    expect(examplePrice(599, "GBP")).toEqual({ amount: 499, currency: "GBP" });
    expect(examplePrice(99, "EUR")).toEqual({ amount: 99, currency: "EUR" });
    expect(examplePrice(599, "JPY")).toEqual({ amount: 900, currency: "JPY" });
  });

  it("rounds the discount down", () => {
    expect(percentOff({ amount: 599, currency: "USD" }, { amount: 2999, currency: "USD" })).toBe(80);
    expect(percentOff({ amount: 99, currency: "USD" }, { amount: 399, currency: "USD" })).toBe(75);
  });

  it("says where each store sells", () => {
    expect(storeReach("kobo")).toBe("All 11 regions");
    expect(storeReach("audible")).toBe("Every region but Brazil");
    expect(storeReach("chirp")).toBe("The US and Canada");
    expect(storeReach("librofm")).toBe("The US, Canada, the UK and Australia");
  });
});
