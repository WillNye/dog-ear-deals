import type { DisplayPrice, RegionCode } from "../../../engine/api";
import { formatMoney } from "../../components";

/*
 * Display prices for book details: "≈ £6.30" with "(US$7.99)". Money itself is the shared formatMoney
 * (ui/components/money.ts), the stand-in for Plan 3's core helpers.
 */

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
