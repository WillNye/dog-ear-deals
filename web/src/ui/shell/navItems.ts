import { Heart, History, Library, Settings, Tag, type LucideIcon } from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

/** Desktop top nav (Settings is the gear on the right). */
export const TOP_NAV: NavItem[] = [
  { to: "/deals", label: "Deals", icon: Tag },
  { to: "/wishlist", label: "Wishlist", icon: Heart },
  { to: "/library", label: "Library", icon: Library },
  { to: "/runs", label: "Runs", icon: History },
];

/** Phone bottom tab bar. */
export const TAB_NAV: NavItem[] = [
  { to: "/deals", label: "Deals", icon: Tag },
  { to: "/wishlist", label: "Wishlist", icon: Heart },
  { to: "/library", label: "Library", icon: Library },
  { to: "/settings", label: "Settings", icon: Settings },
];
