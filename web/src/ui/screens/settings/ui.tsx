import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, cx, ErrorCard, useIsDesktop } from "../../components";
import skel from "../../components/Skeleton/Skeleton.module.css";
import { HeaderRunPill } from "../../shell/HeaderRunPill";
import pill from "./Pill.module.css";
import s from "./Settings.module.css";

/**
 * A Settings section's title. Phone: "‹ Settings" back link with the run pill, then the big title. Desktop: the
 * sidebar already carries the page's h1 ("Settings"), so the section title is an h2 beside it. On phone a visually
 * hidden h1 keeps the same outline.
 */
export function SectionHeader({ title, lede, actions, back = { to: "/settings", label: "Settings" } }: {
  title: string;
  lede?: ReactNode;
  actions?: ReactNode;
  /** Where the back link goes (phone always; desktop only when it isn't Settings, which the sidebar covers). */
  back?: { to: string; label: string };
}) {
  const desktop = useIsDesktop();
  const showBack = !desktop || back.to !== "/settings";
  return (
    <>
      {showBack && (
        <div className={s.back}>
          <Link to={back.to} className={s.backLink}>
            <ChevronLeft aria-hidden="true" />
            {back.label}
          </Link>
          {!desktop && <HeaderRunPill className={s.backPill} />}
        </div>
      )}
      {!desktop && <h1 className="visually-hidden">Settings</h1>}
      <div className={s.sectionHead}>
        <div>
          <h2 className={s.sectionTitle}>{title}</h2>
          {lede && <p className={s.sectionLede}>{lede}</p>}
        </div>
        {actions}
      </div>
    </>
  );
}

export function GroupLabel({ children, aside, danger, id }: { children: ReactNode; aside?: ReactNode; danger?: boolean; id?: string }) {
  return (
    <h3 className={cx(s.glbl, danger && s.glblDanger)} id={id}>
      <span>{children}</span>
      {aside && <em>{aside}</em>}
    </h3>
  );
}

/** A folded grouped-list card. */
export function Group({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div className={s.fw}>
      <div className={cx(s.grp, className)} role={label ? "group" : undefined} aria-label={label}>
        {children}
      </div>
    </div>
  );
}

interface RowContent {
  icon: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  /** Right-hand value ("United States", "1.0.3"). */
  value?: ReactNode;
  /** Folded tangerine count for things needing attention. */
  badge?: number;
  badgeLabel?: string;
  /** Let the second line wrap instead of truncating (sentences). */
  wrapSub?: boolean;
}

function RowInner({ icon, title, sub, value, badge, badgeLabel, wrapSub, chevron }: RowContent & { chevron: boolean }) {
  return (
    <>
      <span className={s.ri} aria-hidden="true">
        {icon}
      </span>
      <span className={cx(s.rt, wrapSub && s.rtWrap)}>
        <b>{title}</b>
        {sub && <span>{sub}</span>}
      </span>
      {value !== undefined && value !== null && <span className={s.rv}>{value}</span>}
      {badge ? (
        <span className={s.badge} aria-label={badgeLabel}>
          {badge}
        </span>
      ) : null}
      {chevron && <ChevronRight className={s.cv} aria-hidden="true" />}
    </>
  );
}

export function RowLink({ to, ...content }: RowContent & { to: string }) {
  return (
    <Link to={to} className={s.row}>
      <RowInner {...content} chevron />
    </Link>
  );
}

export function RowButton({ onClick, disabled, chevron = true, ...content }: RowContent & {
  onClick: ButtonHTMLAttributes<HTMLButtonElement>["onClick"];
  disabled?: boolean;
  chevron?: boolean;
}) {
  return (
    <button type="button" className={s.row} onClick={onClick} disabled={disabled}>
      <RowInner {...content} chevron={chevron} />
    </button>
  );
}

export function RowStatic(content: RowContent) {
  return (
    <div className={s.row}>
      <RowInner {...content} chevron={false} />
    </div>
  );
}

export type PillState = "ok" | "warn" | "off" | "na";

export function StatusPill({ state, children }: { state: PillState; children: ReactNode }) {
  return (
    <span className={cx(pill.pill, pill[state])}>
      <span className={pill.sd} aria-hidden="true" />
      {children}
    </span>
  );
}

/** The small "Unsaved" tag beside a changed control. */
export function UnsavedTag() {
  return <span className={pill.chg}>Unsaved</span>;
}

export function Note({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className={s.fnote}>
      <span aria-hidden="true" style={{ display: "contents" }}>
        {icon}
      </span>
      <span>{children}</span>
    </p>
  );
}

/** Skeleton for a page of grouped rows. */
export function LoadingGroups({ groups = 2, label = "Loading settings" }: { groups?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className={s.stackGap} style={{ marginTop: 18 }}>
      {Array.from({ length: groups }, (_, i) => (
        <div key={i} className={s.skelGroup} aria-hidden="true">
          <i className={skel.line} style={{ width: "38%", height: 14 }} />
          <i className={skel.line} style={{ width: "72%", height: 12 }} />
          <i className={skel.line} style={{ width: "56%", height: 12 }} />
        </div>
      ))}
    </div>
  );
}

export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <ErrorCard
      title={`We couldn't load ${what}.`}
      actions={
        <Button size="sm" variant="primary" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      Nothing was changed. This is usually a hiccup; try again in a moment.
    </ErrorCard>
  );
}

/**
 * Arrow keys for a group of `role="radio"` buttons, as native radios behave: one tab stop (the checked one, or the
 * first), arrows move and select, Home and End jump. Pass the handler to the radiogroup and `tabIndex` to each radio.
 */
export function radioGroupKeys<T>(values: readonly T[], current: T | null | undefined, select: (v: T) => void) {
  const index = values.findIndex((v) => v === current);
  return {
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
      // Arrows move from the focused radio (the checked one, unless nothing is checked yet).
      const from = Math.max(0, radios.indexOf(e.target as HTMLElement));
      const moves: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
      let next: number;
      if (e.key in moves) next = (from + moves[e.key] + values.length) % values.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = values.length - 1;
      else return;
      e.preventDefault();
      select(values[next]);
      radios[next]?.focus();
    },
    tabIndex: (i: number) => (i === (index < 0 ? 0 : index) ? 0 : -1),
  };
}
