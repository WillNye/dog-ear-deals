import { RotateCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Button, EmptyState, ErrorCard, buttonClass } from "../../components";
import styles from "./BookScreen.module.css";

/** The loading skeleton: header, format switch, price rows and a flat step line where the chart will be. */
export function BookSkeleton() {
  return (
    <div className={styles.skeleton} role="status" aria-label="Loading book details">
      <div className={styles.layout} aria-hidden="true">
        <div className={styles.colL}>
          <div className={styles.head}>
            <div className={styles.hd}>
              <div className={styles.skCover} />
              <div className={styles.hdText}>
                <div className={styles.skLine} style={{ width: "86%", height: 22 }} />
                <div className={styles.skLine} style={{ width: "58%", height: 22, marginTop: 8 }} />
                <div className={styles.skLine} style={{ width: "40%", marginTop: 14 }} />
              </div>
            </div>
            <div className={styles.skBlock} style={{ height: 44, marginTop: 18, borderRadius: 14 }} />
            <div className={styles.skBlock} style={{ height: 60, marginTop: 14, borderRadius: 14 }} />
          </div>
        </div>
        <div className={styles.colR}>
          <div className={styles.skPrices}>
            {[0, 1, 2].map((i) => (
              <div key={i} className={styles.skBlock} style={{ height: 92, borderRadius: 14 }} />
            ))}
          </div>
          <ChartSkeleton />
        </div>
      </div>
    </div>
  );
}

/** The mockup's loading chart: a ruled card with a flat step line in hairline grey. */
export function ChartSkeleton({ label }: { label?: string }) {
  return (
    <div className={styles.skChart} {...(label ? { role: "status", "aria-label": label } : {})}>
      <svg viewBox="0 0 300 110" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0,30 H90 V62 H150 V30 H220 V80 H300" fill="none" stroke="var(--hair)" strokeWidth="5" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export function BookNotFound({ headingLevel, showLink }: { headingLevel: 2 | 3; showLink: boolean }) {
  return (
    <EmptyState
      kicker="Not found"
      headingLevel={headingLevel}
      title="We can't find this book."
      actions={
        showLink ? (
          <Link to="/wishlist" className={buttonClass({ variant: "primary", size: "sm" })}>
            Go to your wishlist
          </Link>
        ) : undefined
      }
    >
      It may have left your lists, or this link is out of date.
    </EmptyState>
  );
}

export function BookError({ onRetry }: { onRetry: () => void }) {
  return (
    <ErrorCard
      title="We couldn't load this book."
      actions={
        <Button size="sm" variant="primary" icon={<RotateCw aria-hidden="true" />} onClick={onRetry}>
          Try again
        </Button>
      }
    >
      Your lists and prices are safe on this device. Try again in a moment.
    </ErrorCard>
  );
}
