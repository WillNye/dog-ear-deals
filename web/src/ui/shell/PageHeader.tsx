import type { ReactNode } from "react";
import { Badge } from "../components/Badge/Badge";
import { HeaderRunPill } from "./HeaderRunPill";
import styles from "./PageHeader.module.css";

export interface PageHeaderProps {
  title: ReactNode;
  /** Folded tangerine count beside the title (e.g. 8 deals). */
  count?: number;
  /** Accessible label for the count, e.g. "8 deals". */
  countLabel?: string;
  /** Line under the title, e.g. "Deals on your TBR. <b>Nothing else.</b>". */
  lede?: ReactNode;
  /** Right side on desktop; under the title on phone. */
  actions?: ReactNode;
  /** Show the run pill on phone (desktop shows it in the top nav). Default true. */
  runPill?: boolean;
}

/** The page title block. On phone it also hosts the run pill, since there is no top nav. */
export function PageHeader({ title, count, countLabel, lede, actions, runPill = true }: PageHeaderProps) {
  return (
    <div className={styles.header}>
      <div>
        <div className={styles.row}>
          <div className={styles.titleWrap}>
            <h1 className={styles.title}>{title}</h1>
            {count !== undefined && <Badge kind="count" count={count} label={countLabel} className={styles.count} />}
          </div>
          {runPill && <HeaderRunPill className={styles.pill} />}
        </div>
        {lede && <p className={styles.lede}>{lede}</p>}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  );
}
