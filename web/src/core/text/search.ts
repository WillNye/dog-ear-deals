import type { BookKey } from "../types";
import { transliterate } from "./transliterate";

/** Decision 7: transliterate, lowercase, and collapse every run of non-alphanumerics to one space. */
function fold(s: string): string {
  return transliterate(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** The folded title and authors, stored once per book and searched with one substring test per term. */
export function searchText(b: BookKey): string {
  return fold(b.title + " " + b.authors);
}

/** The unique non-empty words of the folded query, in order. */
export function searchTerms(query: string): string[] {
  return [...new Set(fold(query).split(" ").filter((w) => w !== ""))];
}

/** True iff every term is a substring of `text`. An empty term list matches. */
export function matchesSearch(text: string, terms: readonly string[]): boolean {
  return terms.every((t) => text.includes(t));
}
