// @vitest-environment node
import { describe, expect, it } from "vitest";
import { canonicalMatchTitle, creditedAuthors, normalizeAuthors, normalizeTitle, pyStrip } from "./normalize";

describe("pyStrip", () => {
  it("strips Python's str.strip() whitespace set and nothing else", () => {
    const ws = "\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0            "
      + "    　";
    expect(pyStrip(ws + "x y" + ws)).toBe("x y");
    expect(pyStrip(ws)).toBe("");
    expect(pyStrip("﻿x​")).toBe("﻿x​");
  });
});
describe("normalizeTitle", () => {
  it.each([["Dune: Messiah","Dune"],["The Three Musketeers (Book #1)","The Three Musketeers"],["  Leading spaces  ","Leading spaces"],
    [":starts with colon",""],["(Only parens)",""],["Tab\t","Tab"]])("%j → %j", (r, o) => expect(normalizeTitle(r)).toBe(o));
  it("normalizeTitle strips exactly Python's whitespace", () => {
    expect(normalizeTitle("A　B　")).toBe("A　B");
    expect(normalizeTitle("x\u001fy\u001f")).toBe("x\u001fy");
    expect(normalizeTitle("Keep﻿")).toBe("Keep﻿");
    expect(normalizeTitle("\u0085Nel\u0085")).toBe("Nel");
  });
});
describe("normalizeAuthors", () => {
  it.each([["Frank Herbert, Brian Herbert",["brianherbert","frankherbert"]],["Martin Luther King, Jr.",["jr","martinlutherking"]],
    ["Émile Zola",["emilezola"]],["夏目漱石",["xiamushushi"]],["",[""]],["Foo,",["","foo"]],
    ["J.R.R. Tolkien",["jrrtolkien"]]])("%j → %j", (a, o) => expect(normalizeAuthors(a)).toEqual(o));
  it("accepts a list", () => expect(normalizeAuthors(["Frank Herbert","Brian Herbert"])).toEqual(["brianherbert","frankherbert"]));
});
describe("canonicalMatchTitle", () => {
  it.each([["80 Days Around the World","eighty days around world"],["Eighty Days Around the World","eighty days around world"],
    ["The 100: A Novel","one hundred"],["007 and the Spy","seven spy"],["Catch-22","catch twenty two"],
    ["1984","one thousand nine hundred eighty four"],["12345678 Digits","12345678 digits"],["The Lord of the Rings","lord of rings"],
    ["Ëlan (Vital)","elan"],["1001 Nights","one thousand one nights"],["2000000 Leagues","two million leagues"],
    ["9999999","nine million nine hundred ninety nine thousand nine hundred ninety nine"]])("canonicalMatchTitle(%j)",
    (t, o) => expect(canonicalMatchTitle(t)).toBe(o));
});
describe("creditedAuthors", () => {
  it.each([["Robert Browning, Louise Maude - translator, Penguin Random House Audio, Narrator",["louisemaude","robertbrowning"]],
    ["Crystal Lake Publishing",["crystallakepublishing"]],["Louise Maude translator",["louisemaudetranslator"]],
    ["Ann Leckie (Narrator)",["annleckie"]],["Jo Smith [Editor]",["josmith"]],["Translators Inc",["translatorsinc"]],
    ["Mary Beard — foreword by X",["marybeard"]],["",[""]],["Narrator, Bo Li",["boli"]]])("creditedAuthors(%j)",
    (a, o) => expect(creditedAuthors(a)).toEqual(o));
  it("creditedAuthors uses Python's Unicode word boundaries and $", () => {
    expect(creditedAuthors("ÉAudio Lee, Bo Li")).toEqual(["boli","eaudiolee"]);           // é is \w in Python: no \b before "Audio"
    expect(creditedAuthors("Ann Pressé, Bo Li")).toEqual(["annpresse","boli"]);
    expect(creditedAuthors("Ann Lee - translatorés, Bo Li")).toEqual(["annleetranslatores","boli"]);
    expect(creditedAuthors("Louise Maude - translator\n, Bo Li")).toEqual(["boli","louisemaude"]);  // Python $ matches before a final \n
    expect(creditedAuthors("Louise Maude - translator\nX, Bo Li")).toEqual(["boli","louisemaudetranslatorx"]);
    expect(creditedAuthors("Ann Lee -\rtranslator, Bo Li")).toEqual(["annlee","boli"]);
  });
  it("accepts a list of credits, as the Python does", () => {
    expect(creditedAuthors(["Zed Marlow", "Ada Finch"])).toEqual(["adafinch", "zedmarlow"]);
    expect(creditedAuthors([])).toEqual([]);
    expect(creditedAuthors(["", "Ada Finch"])).toEqual(["adafinch"]);
    expect(creditedAuthors(["Bramble Studios"])).toEqual(["bramblestudios"]); // only an imprint: falls back to it
    expect(creditedAuthors(["Owl Press", "Mina Cole"])).toEqual(["minacole"]);
  });

  it("matches Turkish dotted and dotless i like Python's IGNORECASE", () => {
    expect(creditedAuthors("Ann - İllustrator, Bo Li")).toEqual(["ann", "boli"]);
    expect(creditedAuthors("Ann - ıllustrator, Bo Li")).toEqual(["ann", "boli"]);
    expect(creditedAuthors("Owl PUBLİSHING, Bo Li")).toEqual(["boli"]);
    expect(creditedAuthors("Owl PUBLıSHING, Bo Li")).toEqual(["boli"]);
    expect(creditedAuthors("Ann - İNTRODUCTİON, Bo Li")).toEqual(["ann", "boli"]);
  });
});
