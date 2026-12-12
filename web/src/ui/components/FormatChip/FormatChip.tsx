import { Book, Headphones } from "lucide-react";
import { cx } from "../cx";
import styles from "./FormatChip.module.css";

export type BookFormat = "audiobook" | "ebook";

export interface FormatChipProps {
  format: BookFormat;
  className?: string;
}

const LABEL: Record<BookFormat, string> = { audiobook: "Audiobook", ebook: "Ebook" };

/** Butter chip for Audiobook, mint chip for Ebook. */
export function FormatChip({ format, className }: FormatChipProps) {
  const Icon = format === "audiobook" ? Headphones : Book;
  return (
    <span className={cx(styles.fmt, styles[format], className)}>
      <Icon aria-hidden="true" />
      {LABEL[format]}
    </span>
  );
}
