// @vitest-environment node
import { expect, it } from "vitest";
import { transliterate } from "./transliterate";

it.each([
  ["plain ASCII 123", "plain ASCII 123"], ["Ægir", "AEgir"], ["Straße", "Strasse"], ["Ὅμηρος", "Omeros"],
  ["魯迅", "Lu Xun "], ["Robert Browning 夏目漱石", "Robert Browning Xia Mu Shu Shi "], ["김영하", "gimyeongha"],
  ["Лев Толстой", "Lev Tolstoi"], ["ﬁ", "fi"], ["“q”", "\"q\""], ["\u0080x", "x"], ["😀", ""], ["퟿", ""],
  ["a\ud800b", "ab"], ["\u{F0000}", ""], ["", ""],
])("transliterate(%j) = %j", (s, out) => expect(transliterate(s)).toBe(out));
