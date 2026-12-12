import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { cx } from "../cx";
import { formatCount } from "../formatCount";
import styles from "./Segmented.module.css";

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: string;
  count?: number;
}

export interface SegmentedProps<V extends string = string> {
  options: SegmentedOption<V>[];
  value: V;
  onValueChange: (value: V) => void;
  /** Accessible name for the group, e.g. "Show deals". */
  label: string;
  size?: "sm" | "md";
  className?: string;
}

/** A single-choice segmented control (Radix ToggleGroup). Always keeps one option selected. */
export function Segmented<V extends string = string>({
  options,
  value,
  onValueChange,
  label,
  size = "md",
  className,
}: SegmentedProps<V>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => {
        if (v) onValueChange(v as V);
      }}
      aria-label={label}
      className={cx(styles.seg, size === "sm" && styles.sm, className)}
    >
      {options.map((o) => (
        <ToggleGroup.Item key={o.value} value={o.value} className={styles.item}>
          <span className={styles.text}>{o.label}</span>
          {o.count !== undefined && <i className={styles.count}>{formatCount(o.count)}</i>}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
