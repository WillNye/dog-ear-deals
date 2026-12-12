import { transliterate } from "./transliterate";

/** Python's `str.isspace()` set, which `str.strip()` removes. Unlike JS `trim()`: has U+001C–U+001F and U+0085, lacks U+FEFF. */
const PY_WHITESPACE = new Set(
  "\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0            "
  + "    　",
);

/** Python `str.strip()` with no argument. */
export function pyStrip(s: string): string {
  let start = 0, end = s.length;
  while (start < end && PY_WHITESPACE.has(s[start])) start++;
  while (end > start && PY_WHITESPACE.has(s[end - 1])) end--;
  return s.slice(start, end);
}

/** `book.get_normalized_title`: the title before any ":" or "(", Python-stripped, case kept. */
export function normalizeTitle(raw: string): string {
  return pyStrip(raw.split(":")[0].split("(")[0]);
}

/** `book.get_normalized_authors`: split on ",", transliterate, keep [a-zA-Z0-9], lowercase, sort. */
export function normalizeAuthors(authors: string | readonly string[]): string[] {
  const parts = typeof authors === "string" ? authors.split(",") : authors;
  return parts.map((p) => transliterate(p).replace(/[^a-zA-Z0-9]/g, "").toLowerCase()).sort();
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: readonly (readonly [number, string])[] = [[1_000_000, "million"], [1_000, "thousand"], [100, "hundred"]];
const TITLE_STOP_WORDS = new Set(["the", "a", "an", "and"]);

/** `book_match._int_to_words`: spells 0 to 9,999,999 with no "and", so "100" and "One Hundred" converge. */
function intToWords(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  const [scale, name] = SCALES.find(([s]) => n >= s) as readonly [number, string];
  const head = intToWords(Math.floor(n / scale)) + " " + name;
  return n % scale ? head + " " + intToWords(n % scale) : head;
}

/**
 * `book_match.canonical_match_title`: transliterated, lowercased, subtitle dropped at ":" or "(", punctuation to spaces,
 * numbers of up to 7 digits spelled out, and the stop words the/a/an/and dropped.
 */
export function canonicalMatchTitle(title: string): string {
  const base = transliterate(title ?? "").split(":")[0].split("(")[0].toLowerCase().replace(/[^a-z0-9 ]/g, " ");
  const words: string[] = [];
  for (const word of base.split(" ")) {
    if (!word) continue;
    if (/^[0-9]{1,7}$/.test(word)) words.push(...intToWords(Number(word)).split(" "));
    else words.push(word);
  }
  return words.filter((w) => !TITLE_STOP_WORDS.has(w)).join(" ");
}

// These emulate Python's Unicode `re` (str patterns): \w, \W, \s, `\b`, and `.*$`, where `.` excludes only "\n" and `$`
// also matches before a final "\n". JS defaults differ (Review Focus 2).
const ROLES = "translator|translated|narrator|narrated|editor|edited|illustrator|illustrated|foreword|afterword|introduction|contributor|adapter|adaptation|author|writer";
/** Python's IGNORECASE folds U+0130 and U+0131 to "i"; JS `/iu` does not, so every "i" in a word list becomes a class. */
const ci = (words: string): string => words.replace(/i/g, "[iİı]");
// Known parity limit: under /iu, U+0345 (combining ypogegrammeni) case-folds into \p{L}, which Python's \w excludes,
// and code points new in the engine's Unicode version may classify differently from Python's.
const W = "[\\p{L}\\p{N}_]", NW = "[^\\p{L}\\p{N}_]";                       // Python \w / \W (str patterns)
const S = "[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]"; // Python \s
const ROLE_SUFFIX = new RegExp(`${S}*[-–—(\\[]${S}*(?:${ci(ROLES)})(?!${W})[^\\n]*(?=\\n?$)`, "iu"); // .*$ with Python's $
const ROLE_ONLY = new RegExp(`^${NW}*(?:${ci(ROLES)})${NW}*$`, "iu");
const NON_PERSON = new RegExp(`(?<!${W})(?:${ci("publishing|publisher|publishers|press|audio|audiobooks|media|productions|production|studio|studios|recorded|books|llc|inc|ltd|gmbh")})(?!${W})`, "iu");

/**
 * `book_match.credited_authors`: normalized authors with role labels ("- translator") removed and bare roles and imprints
 * dropped. Falls back to every part when nothing is left.
 */
export function creditedAuthors(authors: string | readonly string[]): string[] {
  const parts = typeof authors === "string" ? authors.split(",") : [...authors];
  const kept: string[] = [];
  for (const part of parts) {
    const p = pyStrip(part.replace(ROLE_SUFFIX, ""));
    if (!p || ROLE_ONLY.test(p) || NON_PERSON.test(p)) continue;
    kept.push(p);
  }
  return normalizeAuthors(kept.length ? kept : parts);
}
