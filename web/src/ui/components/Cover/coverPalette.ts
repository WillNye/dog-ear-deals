/** Number of generated cover palettes (c1–c8 from the mockups). */
export const COVER_PALETTES = 8;

/** Deterministic palette index (0–7) from a title: FNV-1a over the normalised title. */
export function coverPaletteIndex(title: string): number {
  let h = 0x811c9dc5;
  for (const ch of title.trim().toLowerCase()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % COVER_PALETTES;
}
