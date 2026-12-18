import { ChevronDown, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { MIN_DISCOUNT_BOUNDS } from "../../../core";
import type { DealCriteria, RegionCode } from "../../../engine/api";
import { PRICE_CAP_BOUNDS, PRICE_CAPS, Stepper, criteriaFieldErrors, cx, formatMoney, fromMajor, majorUnits } from "../../components";
import { engineErrorCode } from "../../engine/errors";
import styles from "./Criteria.module.css";
import { criteriaText } from "./format";

const QUICK_PCT = [20, 30, 40, 50, 70];

/** Why a save failed, in the UI's words: the engine's code says what kind; its message is never shown. */
function saveError(e: unknown, tried: DealCriteria, region: RegionCode): string {
  if (engineErrorCode(e) !== "invalid_criteria") return "That didn’t save. Try again.";
  const fields = Object.values(criteriaFieldErrors(tried, region));
  return fields.length ? fields.join(" ") : "Those values can’t be saved. Try a different discount or price.";
}

export interface CriteriaSentenceProps {
  criteria: DealCriteria;
  region: RegionCode;
  /** Saves the new criteria. A rejection shows the UI's own words for it, never the error's message. */
  onSave: (next: DealCriteria) => Promise<unknown>;
  /** lg: the criteria card on the summary; sm: a compact sentence. */
  size?: "lg" | "sm";
  className?: string;
}

/** "Show me deals at least [30%] off and under [$8]." Each value opens its editor underneath. */
export function CriteriaSentence({ criteria, region, onSave, size = "lg", className }: CriteriaSentenceProps) {
  const [open, setOpen] = useState<"pct" | "price" | null>(null);
  const [draft, setDraft] = useState<DealCriteria | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editorId = useId();
  const value = draft ?? criteria;
  const text = criteriaText(value, region);
  const currency = value.maxPrice.currency;

  const commit = async (next: DealCriteria) => {
    setDraft(next);
    setError(null);
    try {
      await onSave(next);
      setDraft(null);
    } catch (e) {
      setDraft(null);
      setError(saveError(e, next, region));
    }
  };
  const toggle = (which: "pct" | "price") => setOpen((o) => (o === which ? null : which));
  // On phones the editor opens near the sticky footer: bring all of it into view (scroll-margin clears the footer).
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    editorRef.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [open]);
  const major = majorUnits(value.maxPrice);

  return (
    <div className={cx(styles.wrap, size === "sm" && styles.sm, className)}>
      <p className={styles.sent}>
        Show me deals at least{" "}
        <button
          type="button"
          className={cx(styles.val, open === "pct" && styles.valOn)}
          aria-expanded={open === "pct"}
          aria-controls={editorId}
          aria-label={`Minimum discount, ${text.pct}. Change`}
          onClick={() => toggle("pct")}
        >
          <span className="tnum">{text.pct}</span>
          <ChevronDown aria-hidden="true" />
        </button>{" "}
        off and under{" "}
        <button
          type="button"
          className={cx(styles.val, open === "price" && styles.valOn)}
          aria-expanded={open === "price"}
          aria-controls={editorId}
          aria-label={`Price cap, ${text.price}. Change`}
          onClick={() => toggle("price")}
        >
          <span className="tnum">{text.price}</span>
          <ChevronDown aria-hidden="true" />
        </button>
        .
      </p>

      <div id={editorId} ref={editorRef} className={styles.editorWrap} hidden={open === null}>
        {open === "pct" && (
          <div className={styles.editor}>
            <div className={styles.erow}>
              <div>
                <b>Minimum discount</b>
                <span className="tnum">
                  {MIN_DISCOUNT_BOUNDS.min}–{MIN_DISCOUNT_BOUNDS.max}%
                </span>
              </div>
              <Stepper
                label="Minimum discount"
                value={value.minDiscountPct}
                min={MIN_DISCOUNT_BOUNDS.min}
                max={MIN_DISCOUNT_BOUNDS.max}
                step={5}
                format={(v) => `${v}%`}
                onValueChange={(v) => void commit({ ...value, minDiscountPct: v })}
              />
            </div>
            <div className={styles.quick} role="group" aria-label="Quick picks">
              {QUICK_PCT.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={cx(styles.chip, value.minDiscountPct === p && styles.chipOn)}
                  aria-pressed={value.minDiscountPct === p}
                  onClick={() => void commit({ ...value, minDiscountPct: p })}
                >
                  <span className="tnum">{p}%</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {open === "price" && (
          <div className={styles.editor}>
            <div className={styles.erow}>
              <div>
                <b>Price cap</b>
                <span>The most you’d pay</span>
              </div>
              <Stepper
                label="Price cap"
                value={major}
                min={PRICE_CAP_BOUNDS[currency].min}
                max={PRICE_CAP_BOUNDS[currency].max}
                step={PRICE_CAP_BOUNDS[currency].step}
                format={(v) => formatMoney(fromMajor(v, currency), region, { whole: true })}
                onValueChange={(v) => void commit({ ...value, maxPrice: fromMajor(v, currency) })}
              />
            </div>
            <div className={styles.quick} role="group" aria-label="Quick picks">
              {PRICE_CAPS[currency].map((p) => (
                <button
                  key={p}
                  type="button"
                  className={cx(styles.chip, major === p && styles.chipOn)}
                  aria-pressed={major === p}
                  onClick={() => void commit({ ...value, maxPrice: fromMajor(p, currency) })}
                >
                  <span className="tnum">{formatMoney(fromMajor(p, currency), region, { whole: true })}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {error && (
        <p className={styles.err} role="alert">
          <TriangleAlert aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
}
