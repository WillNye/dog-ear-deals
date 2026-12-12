const COUNT = new Intl.NumberFormat("en");

/** A count as the UI shows it: "37", "1,240". */
export function formatCount(n: number): string {
  return COUNT.format(n);
}
