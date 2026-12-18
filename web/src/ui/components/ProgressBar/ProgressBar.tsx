import { cx } from "../cx";
import styles from "./ProgressBar.module.css";

export interface ProgressBarProps {
  /** 0–1. Omit for an indeterminate bar. */
  value?: number;
  /** Accessible name, e.g. "Checking retailers". */
  label: string;
  /** Text read out with the value, e.g. "3 of 6 retailers". */
  valueText?: string;
  className?: string;
}

/** A thin tangerine progress bar. */
export function ProgressBar({ value, label, valueText, className }: ProgressBarProps) {
  const pct = value === undefined ? undefined : Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={valueText}
      className={cx(styles.prog, pct === undefined && styles.indeterminate, className)}
    >
      <i style={pct === undefined ? undefined : { width: `${pct}%` }} />
    </div>
  );
}
