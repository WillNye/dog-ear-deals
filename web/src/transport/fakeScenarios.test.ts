import { describe, expect, it } from "vitest";
import {
  decodeLibraryItem, decodeLibraryState, decodeLookupOutcome, decodeOnlyOnSale, decodePriceOutcome, decodeWishlistItem,
} from "../engine/ops/decode";
import type { StreamLine } from "../schema/generated";
import { FAKE_WRONG_PASSWORD, FakeTransport, line } from "./fakeTransport";
import { LIBRARY_FIXTURE, scenarios, SCENARIO_NAMES } from "./fakeScenarios";
import type { ScenarioName } from "./fakeScenarios";

const books = [
  { key: "a", title: "The Lantern Keeper", authors: "Mara Quill" },
  { key: "b", title: "Salt Road", authors: "Ines Varga" },
];

async function run(name: ScenarioName, op: string, args: Record<string, unknown> = {}, cursor?: string, locale: "us" | "uk" = "us") {
  const t = new FakeTransport(scenarios[name]);
  const out: StreamLine[] = [];
  for await (const l of t.op({ op, v: 1, locale, args, cursor })) out.push(l);
  return out;
}

describe("fake scenarios", () => {
  it("names every scenario", () => {
    expect([...SCENARIO_NAMES].sort()).toEqual(Object.keys(scenarios).sort());
  });

  it("every happy item decodes with the engine decoder", async () => {
    for (const op of ["audible.library", "kindle.library", "chirp.library", "librofm.library", "kobo.library"])
      for (const l of await run("happy", op)) if (l.type === "item") expect(decodeLibraryItem(l.data)).not.toBeNull();
    for (const l of await run("happy", "audible.search", { books }))
      if (l.type === "item") expect(decodePriceOutcome(l.data)).not.toBeNull();
    for (const [op, args] of [["chirp.search", { books }], ["kobo.search", { books, format: "audiobook" }],
      ["kindle.price", { asins: ["B0AAAAAAAA", "B0BBBBBBBB"] }], ["librofm.price", { isbns: ["9781250313188"] }]] as const) {
      const items = (await run("happy", op, args)).filter((l) => l.type === "item");
      expect(items.length).toBeGreaterThan(0);
      for (const l of items) if (l.type === "item") expect(decodePriceOutcome(l.data), op).not.toBeNull();
    }
    for (const op of ["audible.wishlist", "chirp.wishlist", "librofm.wishlist", "kobo.wishlist"])
      for (const l of await run("happy", op)) if (l.type === "item") expect(decodeWishlistItem(l.data)).not.toBeNull();
    for (const l of await run("happy", "kindle.findAsins", { books }))
      if (l.type === "item") expect(decodeLookupOutcome(l.data)).toMatchObject({ kind: "found", ebookAsin: expect.stringMatching(/^B0/) });
    for (const l of await run("happy", "librofm.findIsbns", { books }))
      if (l.type === "item") expect(decodeLookupOutcome(l.data)?.audiobookIsbn).toMatch(/^979\d{10}$/);
  });

  it("prices are deterministic per ref and use the region currency", async () => {
    const a = await run("happy", "kobo.search", { format: "ebook", books }, undefined, "uk");
    expect(a).toEqual(await run("happy", "kobo.search", { format: "ebook", books }, undefined, "uk"));
    const firstPriced = a.find((l) => l.type === "item" && (l.data as { status: string }).status === "priced");
    if (firstPriced?.type === "item") expect(decodePriceOutcome(firstPriced.data)).toMatchObject({ currency: "GBP", retailer: "kobo_ebook", format: "ebook" });
  });

  it("midRunDrop drops after a checkpoint and resumes from it", async () => {
    const first = await run("midRunDrop", "audible.search", { books });
    expect(first.at(-2)).toEqual(line.checkpoint("drop-1"));
    expect(first.at(-1)).toEqual(line.error("upstream_error", true));
    expect((await run("midRunDrop", "audible.search", { books }, "drop-1")).at(-1)?.type).toBe("done");
  });

  it("kobo.activatePoll completes on the second call", async () => {
    const t = new FakeTransport(scenarios.happy);
    const lines = async () => {
      const o: StreamLine[] = [];
      for await (const l of t.op({ op: "kobo.activatePoll", v: 1, locale: "us" })) o.push(l);
      return o;
    };
    expect(await lines()).toContainEqual(line.item({ status: "pending" }));
    expect((await lines()).map((l) => l.type)).toEqual(["tokens", "item", "done"]);
  });

  it("bigLibrary2000 streams 2,000 kindle items", async () => {
    expect((await run("bigLibrary2000", "kindle.library")).filter((l) => l.type === "item")).toHaveLength(2000);
  });

  it("library markers decode from done.state: Kobo's sync token, Kindle's newest ASIN (its first item)", async () => {
    const kobo = await run("happy", "kobo.library");
    const koboDone = kobo.at(-1);
    expect(koboDone?.type === "done" && decodeLibraryState("kobo.library", koboDone.state ?? null)).toEqual({ koboSyncToken: "kobo-sync-1" });
    const kindle = await run("bigLibrary2000", "kindle.library");
    const first = kindle.find((l) => l.type === "item");
    const decoded = first?.type === "item" ? decodeLibraryItem(first.data) : null;
    const done = kindle.at(-1);
    expect(done?.type === "done" && decodeLibraryState("kindle.library", done.state ?? null)).toEqual({ kindleNewestAsin: "B0BIG00001" });
    expect(decoded?.ebookAsin).toBe("B0BIG00001");
    const happy = (await run("happy", "kindle.library")).at(-1);
    expect(happy?.type === "done" && decodeLibraryState("kindle.library", happy.state ?? null)).toEqual({ kindleNewestAsin: LIBRARY_FIXTURE.kindle[0].ebookAsin });
  });

  it("Chirp's wishlist says it lists only books on sale", async () => {
    const done = (await run("happy", "chirp.wishlist")).at(-1);
    expect(done?.type === "done" && decodeOnlyOnSale(done.state ?? null)).toBe(true);
  });

  it("disabled answers every op with disabled", async () => {
    expect(await run("disabled", "chirp.search", { books })).toEqual([line.error("disabled")]);
  });

  it("sign-in with a wrong password is auth_expired", async () => {
    expect(await run("happy", "chirp.signIn", { username: "u", password: "wrong" })).toEqual([line.error("auth_expired")]);
    // A wrong password a log-spy test can search for: FAKE_WRONG_PASSWORD carries the "fake-secret" mark.
    expect(await run("happy", "librofm.signIn", { username: "u", password: FAKE_WRONG_PASSWORD })).toEqual([line.error("auth_expired")]);
    expect(FAKE_WRONG_PASSWORD).toContain("fake-secret");
  });
});
