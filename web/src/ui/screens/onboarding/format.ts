/** Formatting and region detection for setup screens. Pure functions; Intl only. */
import { CURRENCY_DIGITS, REGION_CURRENCY, REGION_INTL_LOCALE, REGION_LABEL } from "../../../core";
import type { CurrencyCode, DealCriteria, DisplayPrice, Money, RegionCode } from "../../../engine/api";

const scale = (c: CurrencyCode) => 10 ** CURRENCY_DIGITS[c];

/** "$4.99", "£8", "¥1,200". Whole amounts drop the decimals when `whole` is set. */
export function formatMoney(m: Money, region: RegionCode, opts: { whole?: boolean } = {}): string {
  const major = m.amount / scale(m.currency);
  const isWhole = Number.isInteger(major);
  return new Intl.NumberFormat(REGION_INTL_LOCALE[region], {
    style: "currency",
    currency: m.currency,
    ...(opts.whole && isWhole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  }).format(major);
}

/** The bare currency symbol as the region writes it: "$", "£", "€", "R$". */
export function currencySymbol(currency: CurrencyCode, region: RegionCode): string {
  const parts = new Intl.NumberFormat(REGION_INTL_LOCALE[region], { style: "currency", currency }).formatToParts(0);
  const sym = parts.find((p) => p.type === "currency")?.value ?? currency;
  // en-CA / en-AU write "US$"/"A$" only for foreign currencies; the home currency is plain.
  return sym.replace(/^(CA|A|US)\$/, "$");
}

/** A deal price for BookCard: the display amount, and the charged price when it was converted. */
export function priceParts(p: DisplayPrice, region: RegionCode): { amount: string; original?: string } {
  const amount = formatMoney(p.display, region);
  return p.converted ? { amount, original: formatMoney(p.charged, region) } : { amount };
}

/** "Show me deals at least 30% off and under $8." values. */
export function criteriaText(c: DealCriteria, region: RegionCode): { pct: string; price: string } {
  return { pct: `${c.minDiscountPct}%`, price: formatMoney(c.maxPrice, region, { whole: true }) };
}

/** Quick price-cap choices per currency, in major units. */
export const PRICE_CAPS: Readonly<Record<CurrencyCode, readonly number[]>> = {
  USD: [5, 8, 10, 15, 20], EUR: [5, 8, 10, 15, 20], GBP: [5, 8, 10, 15, 20], CAD: [5, 10, 12, 15, 20],
  AUD: [8, 10, 12, 15, 20], NZD: [8, 10, 12, 15, 20], JPY: [500, 800, 1200, 1500, 2000],
  INR: [300, 600, 900, 1200, 1500], BRL: [20, 30, 40, 60, 80],
};
export function majorUnits(m: Money): number {
  return m.amount / scale(m.currency);
}
export function fromMajor(major: number, currency: CurrencyCode): Money {
  return { amount: Math.round(major * scale(currency)), currency };
}

// ---- time ----------------------------------------------------------------------------------------------------------
/** "1:12", "12:05". */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}
/** "8 h", "45 min", "1 min". */
export function formatDuration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  return `${Math.round(min / 60)} h`;
}
/** "Tonight, 9:40 pm", "Today, 1:40 pm", "Tomorrow, 5:40 am", "Sat, 9:40 am". */
export function formatNextCheck(at: number, now: number, region: RegionCode): string {
  const d = new Date(at);
  const time = new Intl.DateTimeFormat(REGION_INTL_LOCALE[region] === "en-US" ? "en-US" : "en-GB", {
    hour: "numeric", minute: "2-digit", hour12: true,
  }).format(d).replace(/\s?([AP])M$/i, (_, a: string) => ` ${a.toLowerCase()}m`);
  const day = (t: number) => {
    const x = new Date(t);
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  };
  const diff = Math.round((day(at) - day(now)) / 86_400_000);
  if (diff === 0) return `${d.getHours() >= 17 ? "Tonight" : "Today"}, ${time}`;
  if (diff === 1) return `Tomorrow, ${time}`;
  return `${new Intl.DateTimeFormat("en-GB", { weekday: "short" }).format(d)}, ${time}`;
}

// ---- regions --------------------------------------------------------------------------------------------------------
/** The 11 regions as the region sheet lists them: the store you buy from, not where you live. */
export const REGION_OPTIONS: readonly { code: RegionCode; label: string }[] = [
  { code: "us", label: "United States & other countries" },
  { code: "ca", label: "Canada" },
  { code: "uk", label: "UK & Ireland" },
  { code: "au", label: "Australia & New Zealand" },
  { code: "fr", label: "France, Belgium, Switzerland" },
  { code: "de", label: "Germany, Austria, Switzerland" },
  { code: "it", label: "Italy" },
  { code: "es", label: "Spain" },
  { code: "jp", label: "Japan" },
  { code: "in", label: "India" },
  { code: "br", label: "Brazil" },
];
export function regionName(region: RegionCode): string {
  return REGION_LABEL[region];
}
export function regionCurrency(region: RegionCode): CurrencyCode {
  return REGION_CURRENCY[region];
}

const BY_COUNTRY: Readonly<Record<string, RegionCode>> = {
  US: "us", CA: "ca", GB: "uk", UK: "uk", IE: "uk", AU: "au", NZ: "au", FR: "fr", BE: "fr", DE: "de", AT: "de",
  IT: "it", ES: "es", JP: "jp", IN: "in", BR: "br",
};
const CANADA_TZ = /^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal|Moncton|Whitehorse|Yellowknife|Iqaluit)$/;

function fromTimeZone(tz: string): RegionCode | null {
  if (tz === "Europe/London" || tz === "Europe/Dublin" || tz === "Europe/Belfast") return "uk";
  if (tz.startsWith("Australia/") || tz === "Pacific/Auckland" || tz === "Pacific/Chatham") return "au";
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "in";
  if (CANADA_TZ.test(tz)) return "ca";
  if (tz === "America/Sao_Paulo") return "br";
  return null;
}

/**
 * The region to suggest, from the browser languages and the time zone (no network call). "en" alone is told apart
 * by the time zone (UK, Australia, India, Canada). Anything unmapped is "United States & other countries".
 */
export function detectRegion(languages: readonly string[], timeZone: string): { region: RegionCode; detected: boolean } {
  for (const tag of languages) {
    const [lang, ...rest] = tag.split("-");
    const country = rest.find((p) => /^[A-Za-z]{2}$/.test(p))?.toUpperCase();
    const l = lang.toLowerCase();
    if (country === "CH") {
      if (l === "fr") return { region: "fr", detected: true };
      if (l === "de") return { region: "de", detected: true };
      if (l === "it") return { region: "it", detected: true };
      continue;
    }
    if (country && BY_COUNTRY[country]) return { region: BY_COUNTRY[country], detected: true };
    if (country) continue;
    const tzRegion = fromTimeZone(timeZone);
    if (l === "en" && tzRegion) return { region: tzRegion, detected: true };
    if (l === "fr" && tzRegion === "ca") return { region: "ca", detected: true };
    if (l === "pt" && tzRegion === "br") return { region: "br", detected: true };
    const byLang: Record<string, RegionCode> = { ja: "jp", de: "de", fr: "fr", it: "it", es: "es", hi: "in" };
    if (byLang[l]) return { region: byLang[l], detected: true };
    if (l === "en") return { region: "us", detected: true };
  }
  return { region: "us", detected: false };
}

export function browserRegion(): { region: RegionCode; detected: boolean } {
  const langs = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  let tz: string;
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    tz = "";
  }
  return detectRegion(langs.filter(Boolean), tz);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
}
export function listJoin(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
