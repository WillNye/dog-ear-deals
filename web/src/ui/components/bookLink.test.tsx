import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { bookPath, bookPathFor, decodeBookKey, encodeBookKey } from "./bookLink";

const BOOKS = [
  { title: "The Lighthouse Cartographer", authors: "Mara Ellison, Ines Duarte" },
  { title: "AC/DC: 50% of a Life", authors: "R. #1 Fan" },
  { title: "What? Why? How?", authors: "A & B" },
  { title: "100% Pure #Bliss/Ruin?", authors: "Percent %25 Encoded" },
  { title: "ノルウェイの森", authors: "村上 春樹" },
  { title: "Война и мир", authors: "Лев Толстой" },
  { title: "Café Ünïcode", authors: "Zoë Ōta" },
  { title: "Emoji 📚🐕‍🦺 Days", authors: "👩🏽‍💻 Coder" },
  { title: 'Quotes "and" \\backslashes\\', authors: "" },
  { title: "", authors: "Only An Author" },
];

function decodeB64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

describe("book route key", () => {
  it("is base64url (no padding) of JSON [title, authors], as the web contract's encodeBookKey", () => {
    expect(encodeBookKey({ title: "A", authors: "B" })).toBe("WyJBIiwiQiJd");
    for (const b of BOOKS) {
      const key = encodeBookKey(b);
      expect(key).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(JSON.parse(decodeB64Url(key))).toEqual([b.title, b.authors]);
    }
  });

  it("ignores extra fields (format, retailer) so every format of a book shares one key", () => {
    const b = { title: "Salt & Static", authors: "J. R. Whitlock" };
    expect(encodeBookKey({ ...b, format: "audiobook" } as typeof b)).toBe(encodeBookKey(b));
  });

  it.each(BOOKS)("round-trips $title", (b) => {
    expect(decodeBookKey(encodeBookKey(b))).toEqual(b);
  });

  it("rejects keys that are not an encoded [title, authors] pair", () => {
    const enc = (v: string) => btoa(v).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(decodeBookKey("")).toBeNull();
    expect(decodeBookKey("not a key!")).toBeNull();
    expect(decodeBookKey("lighthouse")).toBeNull();
    expect(decodeBookKey(enc("{}"))).toBeNull();
    expect(decodeBookKey(enc('["only one"]'))).toBeNull();
    expect(decodeBookKey(enc('["a", 2]'))).toBeNull();
    expect(decodeBookKey(enc('["a", "b", "c"]'))).toBeNull();
    expect(decodeBookKey(enc("\xff\xfe"))).toBeNull(); // not UTF-8
  });

  it.each(BOOKS)("survives the /book/:key route for $title", (b) => {
    function Show() {
      const { key } = useParams();
      const back = key === undefined ? null : decodeBookKey(key);
      return <output>{back ? JSON.stringify([back.title, back.authors]) : "none"}</output>;
    }
    render(
      <MemoryRouter initialEntries={[bookPathFor(b)]}>
        <Routes>
          <Route path="/book/:key" element={<Show />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole("status").textContent).toBe(JSON.stringify([b.title, b.authors]));
    expect(bookPathFor(b)).toBe(bookPath(encodeBookKey(b)));
  });
});
