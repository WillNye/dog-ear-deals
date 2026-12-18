import { Check } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { cx } from "../cx";
import styles from "./Stamp.module.css";

export type StampKind = "discount" | "best" | "connected" | "found" | "imported" | "replaced" | "added";
export type StampTone = "ember" | "ok" | "ink";

export interface StampProps {
  /**
   * Preset: discount ("72% off", pass the text), best ("Best"), connected (green, with a tick), found (big),
   * imported (two-line ink date stamp; pass `date`), replaced (two-line ember date stamp), added (tick).
   */
  kind: StampKind;
  /** Overrides the preset text (required for discount: e.g. "72% off"). */
  children?: ReactNode;
  /** Date line for imported / replaced stamps, e.g. "2 Dec 2026". */
  date?: string;
  /** Overrides the preset tone. */
  tone?: StampTone;
  /** Overrides the preset size. */
  size?: "sm" | "default" | "md" | "lg";
  /** Rotation in degrees. Default -4 (date stamps -3). */
  rotate?: number;
  className?: string;
}

interface Preset {
  tone: StampTone;
  size: "sm" | "default" | "md" | "lg";
  text?: string;
  tick?: boolean;
  dateLabel?: string;
}

const PRESETS: Record<StampKind, Preset> = {
  discount: { tone: "ember", size: "default" },
  best: { tone: "ember", size: "sm", text: "Best" },
  connected: { tone: "ok", size: "md", text: "Connected", tick: true },
  added: { tone: "ember", size: "md", text: "Added", tick: true },
  found: { tone: "ember", size: "lg", text: "Found" },
  imported: { tone: "ink", size: "default", dateLabel: "Imported" },
  replaced: { tone: "ember", size: "default", dateLabel: "Replaced" },
};

/** A rotated rubber stamp with an uneven-ink texture. */
export function Stamp({ kind, children, date, tone, size, rotate, className }: StampProps) {
  const p = PRESETS[kind];
  const s = size ?? p.size;
  const style = { "--stamp-rotate": `${rotate ?? (p.dateLabel ? -3 : -4)}deg` } as CSSProperties;
  if (p.dateLabel) {
    return (
      <span className={cx(styles.stamp, styles.date, styles[tone ?? p.tone], className)} style={style}>
        <i className={styles.dateLabel} style={{ fontStyle: "normal" }}>
          {children ?? p.dateLabel}
        </i>
        {date}
      </span>
    );
  }
  return (
    <span className={cx(styles.stamp, styles[tone ?? p.tone], s !== "default" && styles[s], className)} style={style}>
      {p.tick && <Check aria-hidden="true" />}
      {children ?? p.text}
    </span>
  );
}
