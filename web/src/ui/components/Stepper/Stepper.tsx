import { Minus, Plus } from "lucide-react";
import { Button } from "../Button/Button";
import { cx } from "../cx";
import styles from "./Stepper.module.css";

export interface StepperProps {
  value: number;
  onValueChange: (value: number) => void;
  /** Accessible name, e.g. "Minimum discount". */
  label: string;
  min?: number;
  max?: number;
  step?: number;
  /** Display formatter, e.g. (v) => `${v}%`. */
  format?: (value: number) => string;
  className?: string;
}

/** Minus, value, plus. The value is a live region and the buttons disable at the bounds. */
export function Stepper({
  value,
  onValueChange,
  label,
  min = -Infinity,
  max = Infinity,
  step = 1,
  format = String,
  className,
}: StepperProps) {
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  return (
    <div className={cx(styles.step, className)} role="group" aria-label={label}>
      <Button
        iconOnly
        aria-label={`Decrease ${label}`}
        disabled={value <= min}
        onClick={() => onValueChange(clamp(value - step))}
        icon={<Minus aria-hidden="true" />}
      />
      <output className={styles.value} aria-live="polite">
        {format(value)}
      </output>
      <Button
        iconOnly
        aria-label={`Increase ${label}`}
        disabled={value >= max}
        onClick={() => onValueChange(clamp(value + step))}
        icon={<Plus aria-hidden="true" />}
      />
    </div>
  );
}
