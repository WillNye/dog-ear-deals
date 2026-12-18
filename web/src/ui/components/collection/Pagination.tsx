import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "../Button/Button";
import { cx } from "../cx";
import styles from "./BookCollection.module.css";
import { pageTokens } from "./pageMath";

export interface PaginationProps {
  page: number;
  count: number;
  onPageChange: (page: number) => void;
  label?: string;
}

/** Previous / numbered pages with ellipses / Next. */
export function Pagination({ page, count, onPageChange, label = "Pages" }: PaginationProps) {
  if (count <= 1) return null;
  return (
    <nav aria-label={label} className={styles.pager}>
      <Button
        variant="line"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        icon={<ChevronLeft aria-hidden="true" />}
      >
        Previous
      </Button>
      {pageTokens(page, count).map((t) =>
        typeof t === "number" ? (
          <button
            key={t}
            type="button"
            className={cx(styles.pageBtn, t === page && styles.pageCurrent)}
            aria-current={t === page ? "page" : undefined}
            aria-label={`Page ${t}`}
            onClick={() => onPageChange(t)}
          >
            {t}
          </button>
        ) : (
          <span key={t} className={styles.gap} aria-hidden="true">
            …
          </span>
        ),
      )}
      <Button
        variant="line"
        size="sm"
        disabled={page >= count}
        onClick={() => onPageChange(page + 1)}
        iconAfter={<ChevronRight aria-hidden="true" />}
      >
        Next
      </Button>
    </nav>
  );
}
