import * as RadixSwitch from "@radix-ui/react-switch";
import { useId } from "react";
import { cx } from "../cx";
import styles from "./Switch.module.css";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Visible label, or (with hideLabel) the accessible name. Always required: toggles have labels. */
  label: string;
  hideLabel?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/** An accessible on/off toggle (Radix Switch). */
export function Switch({ checked, onCheckedChange, label, hideLabel, disabled, id, className }: SwitchProps) {
  const autoId = useId();
  const switchId = id ?? autoId;
  const control = (
    <RadixSwitch.Root
      id={switchId}
      className={styles.root}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={hideLabel ? label : undefined}
    >
      <RadixSwitch.Thumb className={styles.thumb} />
    </RadixSwitch.Root>
  );
  if (hideLabel) return <span className={cx(styles.row, className)}>{control}</span>;
  return (
    <span className={cx(styles.row, className)}>
      {control}
      <label htmlFor={switchId} className={styles.label}>
        {label}
      </label>
    </span>
  );
}
