import { CURRENCY_DIGITS, REGION_INTL_LOCALE } from "./codes";
import type { CurrencyCode, RegionCode } from "./codes";
import type { DisplayPrice, Minor, Money } from "./types";

const DECIMAL = /^\s*([+-]?)(\d+\.?\d*|\.\d+)\s*$/;

/**
 * Parses a major-unit amount into integer minor units. Rounds half away from zero on the decimal digits, never on
 * floats. Anything unparseable throws `RangeError`, so a bad price can never become 0.
 */
export function toMinor(major: number | string, currency: CurrencyCode): Minor {
  let text: string;
  if (typeof major === "number") {
    if (!Number.isFinite(major)) throw new RangeError(`toMinor: not a finite number: ${String(major)}`);
    text = String(major);
    if (text.includes("e")) text = major.toFixed(20);
  } else {
    text = major;
  }
  const m = DECIMAL.exec(text);
  if (m === null) throw new RangeError(`toMinor: not a decimal amount: ${JSON.stringify(text)}`);
  const digits = CURRENCY_DIGITS[currency];
  const [whole, frac = ""] = m[2].split(".");
  const padded = frac.padEnd(digits + 1, "0");
  const roundUp = padded.charCodeAt(digits) >= 0x35; // next digit ≥ "5"
  const magnitude = Number((whole || "0") + padded.slice(0, digits)) + (roundUp ? 1 : 0);
  if (!Number.isSafeInteger(magnitude)) throw new RangeError(`toMinor: amount out of range: ${JSON.stringify(text)}`);
  return m[1] === "-" && magnitude !== 0 ? -magnitude : magnitude;
}

export function fromMinor(m: Money): number {
  return m.amount / 10 ** CURRENCY_DIGITS[m.currency];
}

const formatters = new Map<string, Intl.NumberFormat>();

export function formatMoney(m: Money, region: RegionCode): string {
  const locale = REGION_INTL_LOCALE[region];
  const key = locale + "|" + m.currency;
  let f = formatters.get(key);
  if (f === undefined) {
    const d = CURRENCY_DIGITS[m.currency];
    f = new Intl.NumberFormat(locale, {
      style: "currency", currency: m.currency, minimumFractionDigits: d, maximumFractionDigits: d,
    });
    formatters.set(key, f);
  }
  return f.format(fromMinor(m));
}

/** Converted: `"≈ £6.30"` with `"(US$7.99)"`. Otherwise the charged amount alone. */
export function formatDisplayPrice(p: DisplayPrice, region: RegionCode): { primary: string; secondary: string | null } {
  if (p.converted) {
    return { primary: "≈ " + formatMoney(p.display, region), secondary: "(" + formatMoney(p.charged, region) + ")" };
  }
  return { primary: formatMoney(p.charged, region), secondary: null };
}
