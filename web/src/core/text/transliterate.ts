import table from "./unidecode-table.json";

/** Python `unidecode.unidecode(s)` (errors "ignore"), code point by code point. */
export function transliterate(s: string): string {
  // Python Unidecode 1.4.0's tables, one 256-entry array per block of code points (`cp >> 8`). Read here, not at module
  // top level: a top-level property read counts as a side effect, which kept the ~300 KB table in every bundle that
  // imports anything from the core barrel.
  const BLOCKS: Readonly<Record<string, readonly string[] | undefined>> = table.blocks;
  const out: string[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    if (cp < 0x80) out.push(ch);
    else if ((cp >= 0xd800 && cp <= 0xdfff) || cp > 0xeffff) continue;   // lone surrogate, or beyond Unidecode's tables
    else out.push(BLOCKS[cp >> 8]?.[cp & 0xff] ?? "");
  }
  return out.join("");
}
