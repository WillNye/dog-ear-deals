import { useState, type CSSProperties } from "react";
import { cx } from "../cx";
import styles from "./Cover.module.css";
import { coverPaletteIndex } from "./coverPalette";

export interface CoverProps {
  title: string;
  /** Shown small at the foot of a generated cover. */
  author?: string;
  /** The book's image_url; falls back to the generated cover when missing or broken. */
  imageUrl?: string | null;
  /** Width in px or any CSS length. Height follows 2:3. Default: the --cover-w custom property, else 64px. */
  width?: number | string;
  /** Force a palette (0–7) instead of the title hash. */
  palette?: number;
  /**
   * Accessible name. Covers usually sit next to the visible title, so by default they are decorative
   * (aria-hidden). Pass alt to expose the cover as an image.
   */
  alt?: string;
  /** Muted book: desaturated and faded, like the mockup's `.cv.mute`. */
  muted?: boolean;
  className?: string;
}

/** A 2:3 book cover: the image when there is one, otherwise a typographic cover with a palette hashed from the title. */
export function Cover({ title, author, imageUrl, width, palette, alt, muted, className }: CoverProps) {
  const [broken, setBroken] = useState(false);
  const style =
    width === undefined
      ? undefined
      : ({ "--cover-w": typeof width === "number" ? `${width}px` : width } as CSSProperties);
  const a11y = alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true };
  const mutedAttr = muted ? { "data-muted": "true" } : undefined;
  if (imageUrl && !broken) {
    return (
      <div className={cx(styles.cover, muted && styles.muted, className)} style={style} {...a11y} {...mutedAttr}>
        <img
          className={styles.img}
          src={imageUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
        />
      </div>
    );
  }
  const idx = (((palette ?? coverPaletteIndex(title)) % 8) + 8) % 8;
  return (
    <div
      className={cx(styles.cover, styles[`c${idx + 1}`], muted && styles.muted, className)}
      style={style}
      lang="en"
      data-palette={idx}
      {...a11y}
      {...mutedAttr}
    >
      <div className={styles.art}>
        <span className={styles.ct}>{title}</span>
        {author && <span className={styles.ca}>{author}</span>}
      </div>
    </div>
  );
}
