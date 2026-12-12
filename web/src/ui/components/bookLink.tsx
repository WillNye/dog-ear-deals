import { forwardRef, useCallback, type AnchorHTMLAttributes } from "react";
import { Link, useLocation, useNavigate, type Location } from "react-router-dom";

/** Router state that makes /book/:key open as a sheet over `backgroundLocation`. */
export interface BookRouteState {
  backgroundLocation?: Location;
}

export function bookPath(key: string): string {
  return `/book/${encodeURIComponent(key)}`;
}

/** The screen behind the current one, when a book sheet is open. */
export function backgroundOf(location: Location): Location | undefined {
  return (location.state as BookRouteState | null)?.backgroundLocation;
}

/**
 * Opens book details as a sheet over the current screen (the list stays mounted, so Back returns to the same
 * scroll position). Opening another book from inside the sheet keeps the original background.
 */
export function useOpenBook(): (key: string) => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(
    (key: string) => {
      const backgroundLocation = backgroundOf(location) ?? location;
      navigate(bookPath(key), { state: { backgroundLocation } satisfies BookRouteState });
    },
    [navigate, location],
  );
}

export interface BookLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  bookKey: string;
}

/** A link to book details that opens as a sheet over the current screen. */
export const BookLink = forwardRef<HTMLAnchorElement, BookLinkProps>(function BookLink({ bookKey, ...rest }, ref) {
  const location = useLocation();
  const backgroundLocation = backgroundOf(location) ?? location;
  return <Link ref={ref} to={bookPath(bookKey)} state={{ backgroundLocation } satisfies BookRouteState} {...rest} />;
});
