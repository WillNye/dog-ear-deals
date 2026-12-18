import { createContext, useContext } from "react";
import { useNavigationType, type NavigationType } from "react-router-dom";

/**
 * The real navigation type (PUSH / REPLACE / POP). AppRoutes renders the background screen under a fixed
 * `location` while a book sheet is open, and React Router reports POP for everything under such a location, so
 * AppRoutes provides the true value here.
 */
export const NavTypeContext = createContext<NavigationType | null>(null);

/** Navigation type that stays correct under a background location. Falls back to React Router's own value. */
export function useAppNavigationType(): NavigationType {
  const provided = useContext(NavTypeContext);
  const own = useNavigationType();
  return provided ?? own;
}
