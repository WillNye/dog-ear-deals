import type { CurrencyCode, Money } from "../../../engine/api";
import { PRICE_CAP_BOUNDS, fromMajor } from "../../components";

// Money formatting is the shared formatMoney (ui/components/money.ts), so both criteria editors write prices the same way.

/** Short, unambiguous symbol for summaries: "prices in US$". */
export const CURRENCY_TAG: Readonly<Record<CurrencyCode, string>> = {
  USD: "US$", CAD: "CA$", GBP: "£", AUD: "A$", NZD: "NZ$", EUR: "€", JPY: "¥", INR: "₹", BRL: "R$",
};

/** "Prices in US dollars". */
export const CURRENCY_NAME: Readonly<Record<CurrencyCode, string>> = {
  USD: "US dollars", CAD: "Canadian dollars", GBP: "British pounds", AUD: "Australian dollars",
  NZD: "New Zealand dollars", EUR: "euros", JPY: "Japanese yen", INR: "Indian rupees", BRL: "Brazilian reais",
};

/**
 * Parses what the reader typed into the price field: whole units only, like setup's stepper. Accepts "8", "$8",
 * "8.00", "20,000" and spaces. Returns null when it isn't a whole number inside the shared price-cap bounds.
 */
export function parsePriceInput(text: string, currency: CurrencyCode): Money | null {
  const cleaned = text
    .replace(/[\s$€£¥₹]|R\$|[A-Z]/g, "")
    .replace(/[.,]0{1,2}$/, "") // "8.00", "8,0": whole units written with decimals
    .replace(/[.,](?=\d{3}(?:\D|$))/g, ""); // "20,000", "1.500": grouped thousands
  if (!/^\d{1,6}$/.test(cleaned)) return null;
  const major = Number(cleaned);
  const { min, max } = PRICE_CAP_BOUNDS[currency];
  if (major < min || major > max) return null;
  return fromMajor(major, currency);
}

/** "6.8 MB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")} ${units[i]}`;
}
