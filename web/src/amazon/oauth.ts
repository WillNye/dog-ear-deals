/**
 * Amazon sign-in as the "Audible for iPhone" device (retailers inventory §3.2). The verifier and serial are made
 * here and never leave the device until `amazon.register`.
 */

import type { OpRequest } from "../schema/generated";

/** Every proxy locale except Brazil, which has no Amazon sign-in. */
export type AmazonLocale = Exclude<OpRequest["locale"], "br">;

export interface AmazonLocaleEntry {
  countryCode: string;
  domain: string;
  marketplaceId: string;
}

/** Amazon locales: the proxy's `retailers/amazon/locales.py` (a test checks they are equal). */
export const AMAZON_LOCALES: Record<AmazonLocale, AmazonLocaleEntry> = {
  us: { countryCode: "us", domain: "com", marketplaceId: "AF2M0KC94RCEA" },
  ca: { countryCode: "ca", domain: "ca", marketplaceId: "A2CQZ5RBY40XE" },
  uk: { countryCode: "uk", domain: "co.uk", marketplaceId: "A2I9A3Q2GNFNGQ" },
  au: { countryCode: "au", domain: "com.au", marketplaceId: "AN7EY7DTAW63G" },
  fr: { countryCode: "fr", domain: "fr", marketplaceId: "A2728XDNODOQ8T" },
  de: { countryCode: "de", domain: "de", marketplaceId: "AN7V1F1VY261K" },
  it: { countryCode: "it", domain: "it", marketplaceId: "A2N7FU2W2BU2ZC" },
  es: { countryCode: "es", domain: "es", marketplaceId: "ALMIKO4SZCSAR" },
  in: { countryCode: "in", domain: "in", marketplaceId: "AJO3FBRUE6J4S" },
  jp: { countryCode: "jp", domain: "co.jp", marketplaceId: "A1QAP3MOU4173J" },
};

export function isAmazonLocale(value: string): value is AmazonLocale {
  return Object.hasOwn(AMAZON_LOCALES, value);
}

const DEVICE_TYPE = "A2CZJZGLK2JJVM";

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** PKCE verifier: 32 random bytes, base64url without padding (43 chars). */
export function createCodeVerifier(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** base64url(SHA-256(ASCII verifier)) without padding. */
export async function s256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** 32 uppercase hex chars, like `uuid4().hex.upper()`. */
export function buildDeviceSerial(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16))).toUpperCase();
}

/** Hex of the UTF-8 bytes of `serial + "#A2CZJZGLK2JJVM"`. */
export function buildClientId(serial: string): string {
  return hex(new TextEncoder().encode(`${serial}#${DEVICE_TYPE}`));
}

/**
 * Python's `urllib.parse.quote_plus` (what `urlencode` uses): only `A-Za-z0-9_.-~` stay as they are and spaces
 * become `+`. `encodeURIComponent` also leaves `!'()*` alone, so those are escaped here.
 */
function quotePlus(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

/** The sign-in URL with exactly the params of `audible/login.py` `build_oauth_url` (with_username false), in order. */
export async function buildOAuthUrl(o: { locale: AmazonLocale; codeVerifier: string; serial: string }): Promise<string> {
  const { countryCode, domain, marketplaceId } = AMAZON_LOCALES[o.locale];
  const params: [string, string][] = [
    ["openid.oa2.response_type", "code"],
    ["openid.oa2.code_challenge_method", "S256"],
    ["openid.oa2.code_challenge", await s256Challenge(o.codeVerifier)],
    ["openid.return_to", `https://www.amazon.${domain}/ap/maplanding`],
    ["openid.assoc_handle", `amzn_audible_ios_${countryCode}`],
    ["openid.identity", "http://specs.openid.net/auth/2.0/identifier_select"],
    ["pageId", "amzn_audible_ios"],
    ["accountStatusPolicy", "P1"],
    ["openid.claimed_id", "http://specs.openid.net/auth/2.0/identifier_select"],
    ["openid.mode", "checkid_setup"],
    ["openid.ns.oa2", "http://www.amazon.com/ap/ext/oauth/2"],
    ["openid.oa2.client_id", `device:${buildClientId(o.serial)}`],
    ["openid.ns.pape", "http://specs.openid.net/extensions/pape/1.0"],
    ["marketPlaceId", marketplaceId],
    ["openid.oa2.scope", "device_auth_access"],
    ["forceMobileLayout", "true"],
    ["openid.ns", "http://specs.openid.net/auth/2.0"],
    ["openid.pape.max_auth_age", "0"],
  ];
  const query = params.map(([k, v]) => `${quotePlus(k)}=${quotePlus(v)}`).join("&");
  return `https://www.amazon.${domain}/ap/signin?${query}`;
}

/**
 * Finds the first URL containing `/ap/maplanding` anywhere in shared or pasted text (share sheets often prepend
 * the page title) and returns its `openid.oa2.authorization_code`, or null.
 */
export function extractAuthCode(shared: string): string | null {
  for (const candidate of shared.match(/https?:\/\/\S+/g) ?? []) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (!url.pathname.includes("/ap/maplanding")) continue;
    const code = url.searchParams.get("openid.oa2.authorization_code");
    if (code) return code;
  }
  return null;
}
