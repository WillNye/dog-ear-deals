import { CURRENCY_DIGITS, REGION_INTL_LOCALE } from "../../../core/codes";
import type { DisplayPrice, Money, RegionCode } from "../../../engine/api";

/*
 * Local stand-ins for the Plan 3 money helpers (core/money.ts formatMoney / formatDisplayPrice), which are still
 * stubs on this branch. Same output: Intl currency in the region's locale, "≈ £6.30" with "(US$7.99)".
 */

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(region: RegionCode, currency: Money["currency"], whole: boolean): Intl.NumberFormat {
  const locale = REGION_INTL_LOCALE[region];
  const key = `${locale}|${currency}|${whole}`;
  let f = formatters.get(key);
  if (!f) {
    const d = whole ? 0 : CURRENCY_DIGITS[currency];
    f = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: d, maximumFractionDigits: d });
    formatters.set(key, f);
  }
  return f;
}

/** Minor units to major units (cents to dollars; yen stay yen). */
export function toMajor(m: Money): number {
  return m.amount / 10 ** CURRENCY_DIGITS[m.currency];
}

export function formatMoney(m: Money, region: RegionCode): string {
  return formatter(region, m.currency, false).format(toMajor(m));
}

/** "$8" for whole amounts, else "$7.50": for rules and axis labels. */
export function formatMoneyShort(m: Money, region: RegionCode): string {
  const major = toMajor(m);
  return formatter(region, m.currency, Number.isInteger(major)).format(major);
}

/** Converted: "≈ £6.30" with "(US$7.99)". Otherwise the charged amount alone. */
export function formatDisplayPrice(p: DisplayPrice, region: RegionCode): { primary: string; secondary: string | null } {
  if (p.converted) return { primary: `≈ ${formatMoney(p.display, region)}`, secondary: `(${formatMoney(p.charged, region)})` };
  return { primary: formatMoney(p.charged, region), secondary: null };
}

/** Screen-reader wording for a display price: "about £6.30, charged US$7.99". */
export function spokenDisplayPrice(p: DisplayPrice, region: RegionCode): string {
  if (p.converted) return `about ${formatMoney(p.display, region)}, charged ${formatMoney(p.charged, region)}`;
  return formatMoney(p.charged, region);
}
