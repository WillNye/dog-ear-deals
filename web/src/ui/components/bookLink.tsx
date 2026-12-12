import { forwardRef, useCallback, type AnchorHTMLAttributes } from "react";
import { Link, useLocation, useNavigate, type Location } from "react-router-dom";
import type { BookKey, ConcreteFormat } from "../../engine/api";

/** Router state that makes /book/:key open as a sheet over `backgroundLocation`. */
export interface BookRouteState {
  backgroundLocation?: Location;
}

/*
 * The /book/:key route key, as the web contract defines core's encodeBookKey/decodeBookKey: base64url (no padding)
 * of the UTF-8 JSON [title, authors]. Every format of a book shares the key. core's versions are Plan 3 stubs that
 * throw today, so the UI keeps this copy of the same encoding. When Plan 3 merges, replace these two bodies with
 * core's encodeBookKey and decodeBookKey (and keep the round-trip tests in bookLink.test.tsx passing).
 */

/** The route key for a book: base64url(JSON [title, authors]). */
export function encodeBookKey(book: BookKey): string {
  const bytes = new TextEncoder().encode(JSON.stringify([book.title, book.authors]));
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The book a route key names, or null when the key is not one encodeBookKey made. */
export function decodeBookKey(key: string): BookKey | null {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return null;
  try {
    const b64 = key.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [title, authors] = value as unknown[];
    if (typeof title !== "string" || typeof authors !== "string") return null;
    return { title, authors };
  } catch {
    return null;
  }
}

/** The path for a route key, opening on `format` when given (?format=, which book details reads). */
export function bookPath(key: string, format?: ConcreteFormat): string {
  return `/book/${encodeURIComponent(key)}${format ? `?format=${format}` : ""}`;
}

/** The path to a book's details, opening on `format` when given. */
export function bookPathFor(book: BookKey, format?: ConcreteFormat): string {
  return bookPath(encodeBookKey(book), format);
}

/** The screen behind the current one, when a book sheet is open. */
export function backgroundOf(location: Location): Location | undefined {
  return (location.state as BookRouteState | null)?.backgroundLocation;
}

/**
 * Opens book details as a sheet over the current screen (the list stays mounted, so Back returns to the same
 * scroll position). Opening another book from inside the sheet keeps the original background. With a format, the
 * details open on that format (a deal's), instead of the one with the best price.
 */
export function useOpenBook(): (key: string, format?: ConcreteFormat) => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(
    (key: string, format?: ConcreteFormat) => {
      const backgroundLocation = backgroundOf(location) ?? location;
      navigate(bookPath(key, format), { state: { backgroundLocation } satisfies BookRouteState });
    },
    [navigate, location],
  );
}

export interface BookLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  bookKey: string;
  /** Open on this format (?format=). */
  format?: ConcreteFormat;
}

/** A link to book details that opens as a sheet over the current screen. */
export const BookLink = forwardRef<HTMLAnchorElement, BookLinkProps>(function BookLink({ bookKey, format, ...rest }, ref) {
  const location = useLocation();
  const backgroundLocation = backgroundOf(location) ?? location;
  return <Link ref={ref} to={bookPath(bookKey, format)} state={{ backgroundLocation } satisfies BookRouteState} {...rest} />;
});
