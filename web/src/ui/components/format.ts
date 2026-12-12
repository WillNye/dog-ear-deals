// Counts as the UI writes them. Money is in ./money.ts.
const COUNT = new Intl.NumberFormat("en");

/** A count as the UI shows it: "37", "1,240". */
export function formatCount(n: number): string {
  return COUNT.format(n);
}

/** A count and its noun: "1 book", "1,240 books", "2 deals". `many` defaults to `one` + "s". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}
