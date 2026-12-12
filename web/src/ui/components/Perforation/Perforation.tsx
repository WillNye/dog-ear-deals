import type { CSSProperties } from "react";
import { cx } from "../cx";
import styles from "./Perforation.module.css";

export interface PerforationProps {
  /** ticket = dotted with notches (deal sheet); stub = dashed (deal card foot). Default ticket. */
  variant?: "ticket" | "stub";
  /** Notch colour: whatever shows behind the surface (default the sheet scrim). */
  notchColor?: string;
  /** How far the ticket line bleeds past its container's padding, in px. Default 20. */
  bleed?: number;
  className?: string;
}

/** A decorative divider. Hidden from assistive tech. */
export function Perforation({ variant = "ticket", notchColor, bleed, className }: PerforationProps) {
  const style: Record<string, string> = {};
  if (notchColor) style["--notch"] = notchColor;
  if (bleed !== undefined) style["--perf-bleed"] = `${bleed}px`;
  return <div aria-hidden="true" className={cx(styles[variant], className)} style={style as CSSProperties} />;
}
