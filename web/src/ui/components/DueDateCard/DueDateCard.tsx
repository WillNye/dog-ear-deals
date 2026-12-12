import type { CSSProperties } from "react";
import { cx } from "../cx";
import styles from "./DueDateCard.module.css";

export interface DueDateLine {
  text: string;
  /** Ember text (e.g. "ends 13 Dec"). */
  hot?: boolean;
}

export interface DueDateCardProps {
  /** Small caps header, e.g. "Best at". */
  heading: string;
  /** Typewriter lines, e.g. [{ text: "Libro.fm" }, { text: "ends 13 Dec", hot: true }]. */
  lines: DueDateLine[];
  /** Tilt in degrees. Default 2.2. */
  tilt?: number;
  className?: string;
}

/** The library due-date card: ruled, tilted, typewriter metadata. */
export function DueDateCard({ heading, lines, tilt, className }: DueDateCardProps) {
  const style = tilt === undefined ? undefined : ({ "--due-tilt": `${tilt}deg` } as CSSProperties);
  return (
    <div className={cx(styles.due, className)} style={style}>
      <span className={styles.head}>{heading}</span>
      {lines.map((l, i) => (
        <span key={i} className={cx(styles.value, l.hot && styles.hot)}>
          {l.text}
        </span>
      ))}
    </div>
  );
}
