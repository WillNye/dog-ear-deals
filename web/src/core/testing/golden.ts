/// <reference types="node" />
import { readFileSync } from "node:fs";

export type GoldenName = "normalize_title" | "normalize_authors" | "unidecode" | "levenshtein_ratio"
  | "is_matching_authors" | "canonical_match_title" | "credited_authors" | "book_match_index" | "library_export";
export interface GoldenCase<A extends unknown[], E> { id: string; args: A; expected: E }
export interface GoldenFile<A extends unknown[], E> {
  name: GoldenName; version: 1;
  source: { repo: string; commit: string; function: string; libs?: Record<string, string> };
  cases: GoldenCase<A, E>[];
}

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function goldenPath(name: GoldenName): URL {
  return new URL("../../../../tools/golden/vectors/" + name + ".json", import.meta.url);
}

export function parseGolden<A extends unknown[], E>(name: GoldenName, text: string): GoldenFile<A, E> {
  const f = JSON.parse(text) as GoldenFile<A, E>;
  if (f.name !== name) throw new Error(`golden ${name}: name is "${String(f.name)}", expected "${name}"`);
  if (f.version !== 1) throw new Error(`golden ${name}: version must be 1, got ${String(f.version)}`);
  if (!Array.isArray(f.cases) || f.cases.length === 0) throw new Error(`golden ${name}: cases must be non-empty`);
  const seen = new Set<string>();
  for (const c of f.cases) {
    if (typeof c.id !== "string" || !KEBAB.test(c.id)) throw new Error(`golden ${name}: id "${String(c.id)}" is not kebab-case`);
    if (seen.has(c.id)) throw new Error(`golden ${name}: duplicate id "${c.id}"`);
    seen.add(c.id);
  }
  return f;
}

export function readGolden<A extends unknown[], E>(name: GoldenName, url: URL): GoldenFile<A, E> {
  let text: string;
  try {
    text = readFileSync(url, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`golden vector file missing: tools/golden/vectors/${name}.json`, { cause: e });
    }
    throw e;
  }
  return parseGolden<A, E>(name, text);
}

export function loadGolden<A extends unknown[] = unknown[], E = unknown>(name: GoldenName): GoldenFile<A, E> {
  return readGolden<A, E>(name, goldenPath(name));
}

export function closeTo(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9;
}
