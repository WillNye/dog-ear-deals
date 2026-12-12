import { Check, ChevronLeft, Lock } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, Cover, Wordmark, cx, useIsDesktop } from "../../components";
import { STEP_RAIL, TOTAL_STEPS } from "./flow";
import { useSetup } from "./hooks";
import styles from "./Onboarding.module.css";

export interface FrameProps {
  /** 1–6: shows the progress; omit on screens outside the stepper (first check). */
  step?: number;
  /** Where Back goes. Null shows the brand instead (welcome). */
  back?: string | null;
  /** Replaces "Set up later" at the top right. */
  topRight?: ReactNode;
  /** Shown above the heading (the welcome hero). */
  before?: ReactNode;
  /** The page heading (h1). */
  title: ReactNode;
  lede?: ReactNode;
  children?: ReactNode;
  /** The primary action (and anything beside it). */
  actions?: ReactNode;
  /** A link-style secondary action under the primary on phones. */
  secondary?: ReactNode;
  /** Small print under the actions (phone) or left of them (desktop). */
  note?: ReactNode;
  /** Content pinned above the actions (the trust strip). */
  pinned?: ReactNode;
  /** Desktop top bar extra (the region chip). */
  navExtra?: ReactNode;
  /** Centre the heading (import success). */
  center?: boolean;
  /**
   * The heading takes focus on every new step; change this to move focus to it again when the screen's state changes
   * in place (import added, error, the first deal…).
   */
  focusKey?: string;
  className?: string;
}

/** The full-screen stepper: progress, Back, "Set up later", and the pinned footer. A folded card on desktop. */
export function Frame({
  step, back = null, topRight, before, title, lede, children, actions, secondary, note, pinned, navExtra, center, focusKey, className,
}: FrameProps) {
  const desktop = useIsDesktop();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  // Each step replaces the button that was just pressed, so focus would drop to the page. Put it on the heading.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [pathname, focusKey, desktop]);
  const { later } = useSetup();
  const setUpLater = (
    <button type="button" className={styles.skip} onClick={() => void later()}>
      Set up later
    </button>
  );
  const backButton = back ? (
    <Button
      variant="line"
      size="sm"
      iconOnly={!desktop}
      aria-label={desktop ? undefined : "Back"}
      icon={<ChevronLeft aria-hidden="true" />}
      className={desktop ? styles.backDesk : styles.back}
      onClick={() => navigate(back)}
    >
      {desktop ? "Back" : null}
    </Button>
  ) : null;

  if (desktop) {
    return (
      <div className={cx(styles.desk, className)}>
        <header className={styles.dnav}>
          <Wordmark size={22} />
          <div className={styles.dnavSide}>
            {navExtra}
            {topRight ?? setUpLater}
          </div>
        </header>
        {step !== undefined && <StepRail step={step} />}
        <SideCovers />
        <div className={styles.dcardWrap}>
          <div className={styles.dcard}>
            {step !== undefined && <p className={styles.kick}>Step {step} of {TOTAL_STEPS}</p>}
            {before}
            <h1 ref={heading} tabIndex={-1} className={cx(styles.h1, center && styles.center)}>
              {title}
            </h1>
            {lede && <p className={cx(styles.lede, center && styles.center)}>{lede}</p>}
            <div className={styles.content}>{children}</div>
            {pinned && <div className={styles.pinnedDesk}>{pinned}</div>}
            {(actions || note || backButton) && (
              <>
                <div className={styles.tear} aria-hidden="true">
                  <i />
                  <i />
                </div>
                <div className={styles.dfoot}>
                  <p className={styles.dnote}>{note ?? <DefaultNote />}</p>
                  {secondary && <div className={styles.dsecondary}>{secondary}</div>}
                  {backButton}
                  {actions}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={cx(styles.frame, className)}>
      <header className={styles.top}>
        {backButton ?? <Wordmark size={18} />}
        {topRight ?? setUpLater}
      </header>
      {step !== undefined && <Progress step={step} />}
      {before}
      <h1 ref={heading} tabIndex={-1} className={cx(styles.h1, center && styles.center)}>
        {title}
      </h1>
      {lede && <p className={cx(styles.lede, center && styles.center)}>{lede}</p>}
      <div className={styles.content}>{children}</div>
      {(actions || pinned || note) && (
        <footer className={styles.foot}>
          {pinned}
          {actions}
          {secondary}
          {note && <p className={styles.footNote}>{note}</p>}
        </footer>
      )}
    </div>
  );
}

function DefaultNote() {
  return (
    <>
      <Lock aria-hidden="true" />
      Everything stays on this device. No account.
    </>
  );
}

/** Phone progress: one segment per step, then "Step 2 of 6". */
export function Progress({ step }: { step: number }) {
  return (
    <div className={styles.steps}>
      <div
        className={styles.segs}
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={TOTAL_STEPS}
        aria-valuenow={step}
        aria-valuetext={`Step ${step} of ${TOTAL_STEPS}`}
      >
        {Array.from({ length: TOTAL_STEPS }, (_, i) => (
          <i key={i} className={cx(i + 1 < step && styles.segDone, i + 1 === step && styles.segOn)} />
        ))}
      </div>
      <span className="tnum" aria-hidden="true">
        Step {step} of {TOTAL_STEPS}
      </span>
    </div>
  );
}

function StepRail({ step }: { step: number }) {
  return (
    <ol className={styles.rail} aria-label="Setup steps">
      {STEP_RAIL.map((label, i) => {
        const n = i + 1;
        const state = n < step ? "done" : n === step ? "on" : "todo";
        return (
          <li key={label} className={cx(styles.railItem, styles[`rail_${state}`])} aria-current={state === "on" ? "step" : undefined}>
            <i aria-hidden="true">{state === "done" ? <Check /> : n}</i>
            {label}
            {state === "done" && <span className="visually-hidden"> (done)</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** Decorative books either side of the desktop card. */
function SideCovers() {
  return (
    <div className={styles.sides} aria-hidden="true">
      <div className={styles.sideL}>
        <Cover title="Salt & Static" author="J. R. Whitlock" width={96} className={styles.sideA} />
        <Cover title="Everything We Borrowed" author="Lena Duarte" width={96} className={styles.sideB} />
      </div>
      <div className={styles.sideR}>
        <Cover title="Ninety Days of Rain" author="Sam Kowalski" width={96} className={styles.sideC} />
        <Cover title="The Quiet Orchard" author="Hana Sato" width={96} className={styles.sideD} />
      </div>
    </div>
  );
}

/** A heading word in the accent colour ("Where do you keep your <Hl>want-to-read</Hl> list?"). */
export function Hl({ children }: { children: ReactNode }) {
  return <span className={styles.hl}>{children}</span>;
}

/** Section label above a group of options: "READING APPS · Import a file". */
export function SectionLabel({ children, aside, id }: { children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div className={styles.osec}>
      <h2 id={id}>{children}</h2>
      {aside && <em>{aside}</em>}
    </div>
  );
}
