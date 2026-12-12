import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../cx";
import styles from "./CheckCard.module.css";

export interface CheckCardProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Leading icon tile (row layout only). */
  icon?: ReactNode;
  /** Extra content under the text, e.g. the app chips of an import option (row layout only). */
  children?: ReactNode;
  /** row = full-width option (sources); tile = compact 54px grid cell (stores). Default row. */
  layout?: "row" | "tile";
  /** checkbox (default) or radio semantics. A radio does not uncheck itself when clicked again. */
  role?: "checkbox" | "radio";
  disabled?: boolean;
  className?: string;
}

/** A selectable card that dog-ears when selected. */
export function CheckCard({
  checked,
  onCheckedChange,
  title,
  description,
  icon,
  children,
  layout = "row",
  role = "checkbox",
  disabled,
  className,
}: CheckCardProps) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(role === "radio" ? true : !checked)}
      className={cx(
        styles.card,
        layout === "tile" && styles.tile,
        role === "radio" && styles.radio,
        checked && styles.selected,
        className,
      )}
    >
      {layout === "row" && icon && (
        <span className={styles.icon} aria-hidden="true">
          {icon}
        </span>
      )}
      <span className={styles.text}>
        <span className={styles.title}>{title}</span>
        {description && <span className={styles.desc}>{description}</span>}
        {layout === "row" && children && <span className={styles.extra}>{children}</span>}
      </span>
      <span className={styles.ck} aria-hidden="true">
        {checked && <Check />}
      </span>
    </button>
  );
}
