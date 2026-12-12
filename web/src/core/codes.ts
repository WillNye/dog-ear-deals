import type { LibraryItem, OpRequest, TokensLine } from "../schema/generated";

export type RegionCode = OpRequest["locale"]; // "us"|"ca"|"uk"|"au"|"fr"|"de"|"it"|"es"|"jp"|"in"|"br"
export type RetailerCode = LibraryItem["retailer"]; // "audible"|"kindle"|"chirp"|"librofm"|"kobo_ebook"|"kobo_audiobook"
export type ProviderCode = TokensLine["provider"]; // "amazon"|"chirp"|"librofm"|"kobo"
export type FormatCode = "audiobook" | "ebook" | "any"; // "any" = the source's "N/A"
export type ConcreteFormat = Exclude<FormatCode, "any">;
export type CurrencyCode = "USD" | "EUR" | "GBP" | "CAD" | "AUD" | "NZD" | "JPY" | "INR" | "BRL";
export type LibraryExportKind = "storygraph" | "goodreads" | "hardcover" | "custom";

/** Display and settings order. */
export const RETAILERS: readonly RetailerCode[] = ["audible", "kindle", "chirp", "librofm", "kobo_ebook", "kobo_audiobook"];
export const REGIONS: readonly RegionCode[] = ["us", "ca", "uk", "au", "fr", "de", "it", "es", "jp", "in", "br"];
export const RETAILER_FORMAT: Readonly<Record<RetailerCode, ConcreteFormat>> = {
  audible: "audiobook",
  kindle: "ebook",
  chirp: "audiobook",
  librofm: "audiobook",
  kobo_ebook: "ebook",
  kobo_audiobook: "audiobook",
};
export const RETAILER_PROVIDER: Readonly<Record<RetailerCode, ProviderCode>> = {
  audible: "amazon",
  kindle: "amazon",
  chirp: "chirp",
  librofm: "librofm",
  kobo_ebook: "kobo",
  kobo_audiobook: "kobo",
};
export const PROVIDER_RETAILERS: Readonly<Record<ProviderCode, readonly RetailerCode[]>> = {
  amazon: ["audible", "kindle"],
  chirp: ["chirp"],
  librofm: ["librofm"],
  kobo: ["kobo_ebook", "kobo_audiobook"],
};
export const REGION_CURRENCY: Readonly<Record<RegionCode, CurrencyCode>> = {
  us: "USD", ca: "CAD", uk: "GBP", au: "AUD", fr: "EUR", de: "EUR", it: "EUR", es: "EUR", jp: "JPY", in: "INR", br: "BRL",
};
export const REGION_INTL_LOCALE: Readonly<Record<RegionCode, string>> = {
  us: "en-US", ca: "en-CA", uk: "en-GB", au: "en-AU", fr: "fr-FR", de: "de-DE", it: "it-IT", es: "es-ES", jp: "ja-JP", in: "en-IN", br: "pt-BR",
};
export const CURRENCY_DIGITS: Readonly<Record<CurrencyCode, 0 | 2>> = {
  USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, NZD: 2, JPY: 0, INR: 2, BRL: 2,
};
/** Spec §6.7: chirp us,ca; librofm us,ca,uk,au; kobo all; audible/kindle all but br. */
export const RETAILER_REGIONS: Readonly<Record<RetailerCode, readonly RegionCode[]>> = {
  audible: ["us", "ca", "uk", "au", "fr", "de", "it", "es", "jp", "in"],
  kindle: ["us", "ca", "uk", "au", "fr", "de", "it", "es", "jp", "in"],
  chirp: ["us", "ca"],
  librofm: ["us", "ca", "uk", "au"],
  kobo_ebook: ["us", "ca", "uk", "au", "fr", "de", "it", "es", "jp", "in", "br"],
  kobo_audiobook: ["us", "ca", "uk", "au", "fr", "de", "it", "es", "jp", "in", "br"],
};
/** Retailers whose search and price ops run without a sign-in (ownership then unknown). Decision §6.2. */
export const ANONYMOUS_PRICING: readonly RetailerCode[] = ["chirp"];
/** Retailers with a wishlist the app can sync (Kindle has none; one Kobo wishlist serves both Kobo stores). The engine's
 *  op catalog (WISHLIST_OP) must agree; engine/ops/catalog.test.ts checks it. */
export const WISHLIST_RETAILERS: readonly RetailerCode[] = ["audible", "chirp", "librofm", "kobo_ebook", "kobo_audiobook"];
export const hasWishlist = (retailer: RetailerCode): boolean => WISHLIST_RETAILERS.includes(retailer);

// Display names: the only place they are defined.
export const RETAILER_LABEL: Readonly<Record<RetailerCode, string>> = {
  audible: "Audible",
  kindle: "Kindle",
  chirp: "Chirp",
  librofm: "Libro.fm",
  kobo_ebook: "Kobo eBooks",
  kobo_audiobook: "Kobo audiobooks",
};
export const PROVIDER_LABEL: Readonly<Record<ProviderCode, string>> = {
  amazon: "Amazon", chirp: "Chirp", librofm: "Libro.fm", kobo: "Kobo",
};
export const FORMAT_LABEL: Readonly<Record<FormatCode, string>> = {
  audiobook: "Audiobook", ebook: "E-book", any: "Either format",
};
export const REGION_LABEL: Readonly<Record<RegionCode, string>> = {
  us: "United States", ca: "Canada", uk: "United Kingdom", au: "Australia", fr: "France", de: "Germany",
  it: "Italy", es: "Spain", jp: "Japan", in: "India", br: "Brazil",
};
export const EXPORT_KIND_LABEL: Readonly<Record<LibraryExportKind, string>> = {
  storygraph: "StoryGraph", goodreads: "Goodreads", hardcover: "Hardcover", custom: "Spreadsheet",
};
