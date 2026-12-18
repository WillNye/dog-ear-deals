/**
 * The only retailer URLs the UI turns into links: https, no credentials, the default port, and a host that is one of
 * that retailer's own sites (or a subdomain of one). Product URLs come from the proxy, but the stored rows, the
 * sample engine and rows saved by older versions reach the screens without the decoder's check, so every link
 * checks again here.
 *
 * Hosts mirror where the proxy builds product URLs (proxy/dogear_proxy/retailers/): Kindle `www.amazon.<domain>`,
 * Audible `www.audible.<domain>` for every Amazon locale (amazon/locales.py), Libro.fm `libro.fm`, Chirp
 * `www.chirpbooks.com`, Kobo `www.kobo.com`.
 */
import type { RetailerCode } from "../../engine/api";

/** amazon/locales.py: us, ca, uk, au, fr, de, it, es, in, jp. */
const AMAZON_DOMAINS = ["com", "ca", "co.uk", "com.au", "fr", "de", "it", "es", "in", "co.jp"] as const;

const KOBO = ["kobo.com"];
export const RETAILER_HOSTS: Readonly<Record<RetailerCode, readonly string[]>> = {
  kindle: AMAZON_DOMAINS.map((d) => `amazon.${d}`),
  audible: AMAZON_DOMAINS.map((d) => `audible.${d}`),
  librofm: ["libro.fm"],
  chirp: ["chirpbooks.com"],
  kobo_ebook: KOBO,
  kobo_audiobook: KOBO,
};

/** The URL, normalised, when it is safe to link to as this retailer's page; otherwise null (render no link). */
export function safeRetailerUrl(retailer: RetailerCode, url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const hosts = RETAILER_HOSTS[retailer] ?? [];
  return hosts.some((h) => host === h || host.endsWith(`.${h}`)) ? u.href : null;
}
