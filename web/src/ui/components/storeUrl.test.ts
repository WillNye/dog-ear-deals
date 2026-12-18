import { describe, expect, it } from "vitest";
import { safeRetailerUrl } from "./storeUrl";

describe("safeRetailerUrl", () => {
  it("passes the product URLs the proxy builds, in every supported region", () => {
    for (const d of ["com", "ca", "co.uk", "com.au", "fr", "de", "it", "es", "in", "co.jp"]) {
      expect(safeRetailerUrl("kindle", `https://www.amazon.${d}/dp/B0ABCDEFGH`)).toBe(`https://www.amazon.${d}/dp/B0ABCDEFGH`);
      expect(safeRetailerUrl("audible", `https://www.audible.${d}/pd/B0ABCDEFGH`)).toBe(`https://www.audible.${d}/pd/B0ABCDEFGH`);
    }
    expect(safeRetailerUrl("librofm", "https://libro.fm/audiobooks/9781234567890")).toBe("https://libro.fm/audiobooks/9781234567890");
    expect(safeRetailerUrl("chirp", "https://www.chirpbooks.com/audiobooks/salt-static")).toBe("https://www.chirpbooks.com/audiobooks/salt-static");
    expect(safeRetailerUrl("kobo_ebook", "https://www.kobo.com/ca/en/ebook/salt")).toBe("https://www.kobo.com/ca/en/ebook/salt");
    expect(safeRetailerUrl("kobo_audiobook", "https://www.kobo.com/gb/en/audiobook/salt")).toBe("https://www.kobo.com/gb/en/audiobook/salt");
    expect(safeRetailerUrl("kindle", "https://WWW.Amazon.com./dp/X")).toBe("https://www.amazon.com./dp/X");
  });

  it("refuses other schemes, credentials, odd ports and anything that isn't a URL", () => {
    expect(safeRetailerUrl("kindle", "javascript:alert(1)")).toBeNull();
    expect(safeRetailerUrl("kindle", "JavaScript://www.amazon.com/%0aalert(1)")).toBeNull();
    expect(safeRetailerUrl("kindle", "http://www.amazon.com/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "data:text/html,hi")).toBeNull();
    expect(safeRetailerUrl("kindle", "https://user:pw@www.amazon.com/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "https://www.amazon.com:8443/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "")).toBeNull();
    expect(safeRetailerUrl("kindle", null)).toBeNull();
  });

  it("refuses foreign hosts, lookalikes and another retailer's host", () => {
    expect(safeRetailerUrl("kindle", "https://evil.example/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "https://amazon.com.evil.example/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "https://evilamazon.com/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "https://www.amazon.cn/dp/X")).toBeNull();
    expect(safeRetailerUrl("librofm", "https://libro.fm.evil.example/x")).toBeNull();
    expect(safeRetailerUrl("chirp", "https://notchirpbooks.com/x")).toBeNull();
    expect(safeRetailerUrl("kobo_ebook", "https://kobo.com@evil.example/x")).toBeNull();
    expect(safeRetailerUrl("audible", "https://www.amazon.com/dp/X")).toBeNull();
    expect(safeRetailerUrl("kindle", "https://www.audible.com/pd/X")).toBeNull();
  });
});
