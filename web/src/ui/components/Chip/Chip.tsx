import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cx } from "../cx";
import styles from "./Chip.module.css";

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Selected (ink fill). Sets aria-pressed unless `aria-pressed` / `aria-expanded` semantics are supplied. */
  selected?: boolean;
  /** Leading icon. */
  icon?: ReactNode;
  /** Trailing icon (e.g. a chevron for menus). */
  iconAfter?: ReactNode;
  /** Optional count shown in a small tab at the end. */
  count?: number;
}

/** Filter chip: a filled tab with a hairline. */
export const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  { selected, icon, iconAfter, count, className, children, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={rest["aria-expanded"] === undefined && rest["aria-haspopup"] === undefined ? !!selected : undefined}
      className={cx(styles.chip, selected && styles.on, className)}
      {...rest}
    >
      {icon}
      {children}
      {count !== undefined && <span className={cx(styles.count, "tnum")}>{count}</span>}
      {iconAfter}
    </button>
  );
});
