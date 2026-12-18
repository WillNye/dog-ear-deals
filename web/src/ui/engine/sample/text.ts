/** Small local stand-ins for the Plan 3 text helpers (the core versions are stubs until Plan 3 lands). */
import type { BookKey } from "../../../engine/api";

export function foldText(s: string): string {
  return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

/** Spec: `s.split(":")[0].split("(")[0].trim()`, case kept. */
export function normalizeTitle(raw: string): string {
  return raw.split(":")[0].split("(")[0].trim();
}

export function normalizeAuthors(authors: string): string[] {
  return authors
    .split(",")
    .map((a) => foldText(a).replace(/[^a-zA-Z0-9]/g, "").toLowerCase())
    .filter(Boolean)
    .sort();
}

/** Strict dedupe key: title + normalized authors. */
export function matchKey(b: BookKey): string {
  return `${b.title}\u001f${normalizeAuthors(b.authors).join(",")}`;
}

/** Exact key: raw title and authors (mute preferences, series). */
export function exactKey(b: BookKey): string {
  return JSON.stringify([b.title, b.authors]);
}

export function searchText(b: BookKey): string {
  return foldText(`${b.title} ${b.authors}`).toLowerCase();
}

export function matchesSearch(text: string, query: string | undefined): boolean {
  if (!query) return true;
  const terms = foldText(query).toLowerCase().split(/\s+/).filter(Boolean);
  return terms.every((t) => text.includes(t));
}

export function slug(s: string): string {
  return foldText(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
