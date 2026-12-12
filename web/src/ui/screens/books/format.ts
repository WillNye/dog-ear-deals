import type { DisplayPrice, RegionCode } from "../../../engine/api";
import { formatMoney, type BookPrice } from "../../components";

/** A deal price for BookCard: "≈ £6.30 ($7.99)" when converted, else "$4.99"; plus the "72% off" stamp. */
export function bookPrice(p: DisplayPrice, discountPct: number, region: RegionCode | null): BookPrice {
  return {
    amount: formatMoney(p.display, region),
    original: p.converted ? formatMoney(p.charged, region) : undefined,
    discount: discountPct > 0 ? `${discountPct}% off` : undefined,
  };
}

/** Library shelf tag: "AUD" over the first three letters of the author's surname, like a call number. */
export function callNumber(retailerLabel: string, authors: string): { shelf: string; mark: string } {
  const first = authors.split(/,|&| and /)[0]?.trim() ?? "";
  const surname = first.split(/\s+/).filter(Boolean).pop() ?? "";
  const letters = surname.normalize("NFD").replace(/[^A-Za-z]/g, "");
  return { shelf: retailerLabel.slice(0, 3).toUpperCase(), mark: (letters.slice(0, 3) || "—").toUpperCase() };
}
