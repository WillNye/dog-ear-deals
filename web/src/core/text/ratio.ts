/** `book.is_matching_authors` passes rapidfuzz `score_cutoff=.8` (Decision 2). */
const MATCH_CUTOFF = 0.8;

/** rapidfuzz Indel distance over code points: insertions plus deletions, `|a| + |b| − 2·LCS`. */
export function indelDistance(a: string, b: string): number {
  const x = Array.from(a), y = Array.from(b);
  let prev = new Array<number>(y.length + 1).fill(0);
  let cur = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    [prev, cur] = [cur, prev];
  }
  return x.length + y.length - 2 * prev[y.length];
}

/** rapidfuzz `fuzz.ratio` / 100: `1 − indel / (|a| + |b|)` over code points; ("", "") → 1. */
export function levenshteinRatio(a: string, b: string): number {
  const lensum = Array.from(a).length + Array.from(b).length;
  return lensum === 0 ? 1 : 1 - indelDistance(a, b) / lensum;
}

/**
 * `book.is_matching_authors`: some pair is at least 80% similar, with rapidfuzz's cutoff arithmetic
 * (normalized distance ≤ 1 − 0.8 in float64), so a pair at exactly 0.8 does not match.
 */
export function isMatchingAuthors(a: readonly string[], b: readonly string[]): boolean {
  return a.some((x) => b.some((y) => {
    const lensum = Array.from(x).length + Array.from(y).length;
    return lensum === 0 || indelDistance(x, y) / lensum <= 1 - MATCH_CUTOFF;
  }));
}
