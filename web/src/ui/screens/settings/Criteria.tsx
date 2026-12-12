import { ChevronDown, CircleCheck, Info, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MIN_DISCOUNT_BOUNDS, REGION_CURRENCY } from "../../../core";
import type { DealCriteria, Settings } from "../../../engine/api";
import {
  Chip, criteriaFieldErrors, cx, Stepper, useToast, formatMoney, fromMajor, majorUnits, PRICE_CAP_BOUNDS, PRICE_CAPS, plural,
} from "../../components";
import { engineErrorCode } from "../../engine/errors";
import { useEngine } from "../../engine/provider";
import { useSettingsData } from "./context";
import c from "./Criteria.module.css";
import { currencySymbol } from "../onboarding/format";
import { CURRENCY_TAG, parsePriceInput } from "./format";
import s from "./Settings.module.css";
import { LoadError, LoadingGroups, Note, SectionHeader } from "./ui";
import { useEngineQuery } from "./useEngineData";

const QUICK_DISCOUNTS = [20, 30, 50, 70];
const SAVE_DELAY_MS = 600;

/** Deal criteria (mockup 03): the sentence editor. Saves as you go, with a toast and Undo. */
export function CriteriaPage() {
  const { settings } = useSettingsData();
  const header = <SectionHeader title="Deal criteria" lede="We only show a deal when it passes both." />;
  if (settings.error) {
    return (
      <>
        {header}
        <LoadError what="your deal criteria" onRetry={settings.reload} />
      </>
    );
  }
  if (!settings.data) {
    return (
      <>
        {header}
        <LoadingGroups groups={2} label="Loading deal criteria" />
      </>
    );
  }
  return (
    <>
      {header}
      {/* A region change rebases the criteria to a new currency: start the editor afresh. */}
      <CriteriaEditor key={settings.data.criteria.maxPrice.currency} saved={settings.data} />
    </>
  );
}

function sameCriteria(a: DealCriteria, b: DealCriteria) {
  return a.minDiscountPct === b.minDiscountPct && a.maxPrice.amount === b.maxPrice.amount && a.maxPrice.currency === b.maxPrice.currency;
}

const criteriaKey = (c: DealCriteria) => `${c.minDiscountPct}|${c.maxPrice.amount}|${c.maxPrice.currency}`;

type FieldErrors = Partial<Record<"maxPrice" | "minDiscountPct", string>>;

/**
 * Field errors for a save the engine refused. The engine says only that the criteria were invalid
 * ("invalid_criteria: <detail>"); which field, and the words, come from the UI's own check. A refusal the UI's check
 * can't place gives no fields (the hint asks for a different value). Any other failure is null: Try again.
 */
function fieldErrors(e: unknown, criteria: DealCriteria, region: Settings["region"]): FieldErrors | null {
  if (engineErrorCode(e) !== "invalid_criteria") return null;
  return criteriaFieldErrors(criteria, region);
}

function CriteriaEditor({ saved }: { saved: Settings }) {
  const engine = useEngine();
  const toast = useToast();
  const region = saved.region;
  const currency = REGION_CURRENCY[region];
  const [pct, setPct] = useState(saved.criteria.minDiscountPct);
  const [priceText, setPriceText] = useState(() => String(majorUnits(saved.criteria.maxPrice)));
  const [saving, setSaving] = useState(false);
  /** The save that failed: the hint offers Try again; validation errors show under their field. */
  const [failed, setFailed] = useState<{ criteria: DealCriteria; fields: FieldErrors | null } | null>(null);
  // What this editor knows is saved. It moves on a successful save or an Undo at once, without waiting for the
  // engine's (throttled) refresh, so an Undo never triggers a second save.
  // The engine's refresh of an earlier write (say, the save an Undo just reversed) can land after the Undo: only a
  // value this editor never wrote (another tab, a region change) moves the baseline.
  const [base, setBase] = useState(saved.criteria);
  const [seen, setSeen] = useState(saved.criteria);
  const [written, setWritten] = useState<readonly string[]>([]);
  if (!sameCriteria(seen, saved.criteria)) {
    setSeen(saved.criteria);
    if (!written.includes(criteriaKey(saved.criteria))) setBase(saved.criteria);
  }
  const priceId = useId();
  const errId = useId();
  const pctErrId = useId();
  const priceRef = useRef<HTMLInputElement>(null);
  const discountRef = useRef<HTMLDivElement>(null);

  const priceMoney = parsePriceInput(priceText, currency);
  const priceOk = priceMoney !== null;
  const bounds = PRICE_CAP_BOUNDS[currency];
  const minText = formatMoney(fromMajor(bounds.min, currency), region, { whole: true });
  const maxText = formatMoney(fromMajor(bounds.max, currency), region, { whole: true });
  const last = formatMoney(base.maxPrice, region, { whole: true });
  const symbol = currencySymbol(currency, region);

  // What would be saved now: the typed price when it's valid, otherwise the discount alone with the old price.
  const next: DealCriteria = { minDiscountPct: pct, maxPrice: priceMoney ?? base.maxPrice };
  const dirty = !sameCriteria(next, base);
  const retrying = failed !== null && sameCriteria(failed.criteria, next);

  const save = (criteria: DealCriteria, prev: DealCriteria, undo: boolean) => {
    setWritten((w) => (w.includes(criteriaKey(criteria)) ? w : [...w, criteriaKey(criteria)]));
    setSaving(true);
    setFailed(null);
    engine
      .updateSettings({ criteria })
      .then(
        () => {
          setBase(criteria);
          if (undo) {
            toast.show({ message: "Undone" });
            return;
          }
          const parts: string[] = [];
          if (criteria.minDiscountPct !== prev.minDiscountPct) parts.push(`at least ${criteria.minDiscountPct}% off`);
          if (criteria.maxPrice.amount !== prev.maxPrice.amount) parts.push(`under ${formatMoney(criteria.maxPrice, region, { whole: true })}`);
          toast.show({
            message: `Saved · deals ${parts.join(", ")}`,
            action: {
              label: "Undo",
              onAction: () => {
                setPct(prev.minDiscountPct);
                setPriceText(String(majorUnits(prev.maxPrice)));
                setBase(prev);
                saveRef.current(prev, criteria, true);
              },
            },
          });
        },
        (e: unknown) => {
          const fields = fieldErrors(e, criteria, region);
          setFailed({ criteria, fields });
          if (!fields) {
            toast.show({
              message: undo ? "We couldn't undo that." : "We couldn't save your criteria.",
              tone: "warn",
              action: { label: "Try again", onAction: () => saveRef.current(criteria, prev, undo) },
            });
          }
        },
      )
      .finally(() => setSaving(false));
  };
  const saveRef = useRef(save);
  const nextRef = useRef(next);
  const baseRef = useRef(base);
  useEffect(() => {
    saveRef.current = save;
    nextRef.current = next;
    baseRef.current = base;
  });
  const pendingKey = criteriaKey(next);

  // Saves as you go, a moment after the last change. A failed save waits for Try again or a new value.
  useEffect(() => {
    if (!dirty || retrying) return;
    const t = setTimeout(() => saveRef.current(nextRef.current, baseRef.current, false), SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [pendingKey, dirty, retrying]);

  const deals = useEngineQuery(
    (e) => e.deals({ mode: "all", sort: "discount", dir: "desc", window: { offset: 0, limit: 1 } }),
    ["settings", "prices", "tbr", "prefs", "runs"],
  );

  const pctText = `${pct}%`;
  const priceShown = priceOk ? formatMoney(priceMoney, region, { whole: true }) : `${symbol}${priceText.trim() || "0"}`;
  const discountSavedOnly = !priceOk && pct === base.minDiscountPct && pct !== saved.criteria.minDiscountPct;
  const fieldPrice = retrying ? failed.fields?.maxPrice : undefined;
  const fieldPct = retrying ? failed.fields?.minDiscountPct : undefined;
  const priceBad = !priceOk || !!fieldPrice;

  let hint: ReactNode;
  let hintIcon: ReactNode = <CircleCheck aria-hidden="true" />;
  if (saving) {
    hint = "Saving…";
    hintIcon = <LoaderCircle aria-hidden="true" style={{ color: "var(--muted)" }} />;
  } else if (retrying && failed.fields) {
    hint = fieldPrice || fieldPct ? "Not saved. Fix the highlighted value." : "Not saved. Try a different discount or price.";
    hintIcon = <TriangleAlert aria-hidden="true" className={c.hintBad} />;
  } else if (retrying) {
    hintIcon = <TriangleAlert aria-hidden="true" className={c.hintBad} />;
    hint = (
      <>
        Didn't save.{" "}
        <button type="button" className={c.retry} onClick={() => save(failed.criteria, base, false)}>
          Try again
        </button>
      </>
    );
  } else if (!priceOk) {
    hintIcon = <TriangleAlert aria-hidden="true" className={c.hintBad} />;
    hint = discountSavedOnly ? "Discount saved. Fix the price to save it too." : "Fix the price to save it.";
  } else if (dirty) {
    hint = "Saving in a moment…";
  } else {
    hint = "Saved. Changes save as you go.";
  }

  return (
    <div className={c.wrap}>
      <div className={s.fw}>
        <div className={c.sent}>
          Show me deals at least{" "}
          <button
            type="button"
            className={cx(c.tok, fieldPct && c.tokBad)}
            aria-label={`Minimum discount ${pctText}. Change`}
            onClick={() => discountRef.current?.querySelector("button")?.focus()}
          >
            {pctText}
            <ChevronDown aria-hidden="true" />
          </button>{" "}
          off and under{" "}
          <button
            type="button"
            className={cx(c.tok, priceBad && c.tokBad)}
            aria-label={`Maximum price ${priceOk ? priceShown : "not set"}. Change`}
            onClick={() => priceRef.current?.focus()}
          >
            <span className="tnum">{priceShown}</span>
            {priceOk ? <ChevronDown aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
          </button>
          .
          <p className={c.hint} aria-live="polite">
            {hintIcon}
            <span>{hint}</span>
          </p>
        </div>
      </div>

      <div className={c.ed}>
        <div className={c.eh}>
          <b>Minimum discount</b>
          <span>
            {MIN_DISCOUNT_BOUNDS.min}% – {MIN_DISCOUNT_BOUNDS.max}%
          </span>
        </div>
        <div ref={discountRef}>
          <Stepper
            className={c.stepper}
            label="Minimum discount"
            value={pct}
            onValueChange={setPct}
            min={MIN_DISCOUNT_BOUNDS.min}
            max={MIN_DISCOUNT_BOUNDS.max}
            step={5}
            format={(v) => `${v}%`}
          />
        </div>
        {fieldPct && (
          <div className={c.emsg} id={pctErrId} role="alert">
            <TriangleAlert aria-hidden="true" />
            <div>{fieldPct}</div>
          </div>
        )}
        <div className={c.quick} role="group" aria-label="Quick discounts">
          {QUICK_DISCOUNTS.map((v) => (
            <Chip key={v} selected={pct === v} onClick={() => setPct(v)}>
              {v}%
            </Chip>
          ))}
        </div>
      </div>

      <div className={cx(c.ed, priceBad && c.edBad)}>
        <div className={c.eh}>
          <label htmlFor={priceId}>Maximum price</label>
          <span>in {CURRENCY_TAG[currency]} · your region</span>
        </div>
        <div className={cx(c.fld, priceBad && c.fldBad)}>
          <span className={c.cur} aria-hidden="true">
            {symbol}
          </span>
          <input
            ref={priceRef}
            id={priceId}
            inputMode="numeric"
            autoComplete="off"
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
            aria-invalid={priceBad}
            aria-describedby={priceBad ? errId : undefined}
          />
          <span className={c.unit}>{currency}</span>
        </div>
        {priceBad && (
          <div className={c.emsg} id={errId} role="alert">
            <TriangleAlert aria-hidden="true" />
            <div>
              {fieldPrice ?? `Enter a whole price between ${minText} and ${maxText}.`}
              <span>Your last limit, {last}, still applies until then.</span>
            </div>
          </div>
        )}
        <div className={c.quick} role="group" aria-label="Quick prices">
          {PRICE_CAPS[currency].slice(0, 4).map((v) => {
            const m = fromMajor(v, currency);
            return (
              <Chip key={v} selected={priceOk && priceMoney.amount === m.amount} onClick={() => setPriceText(String(v))}>
                {formatMoney(m, region, { whole: true })}
              </Chip>
            );
          })}
        </div>
      </div>

      <Note icon={<Info />}>
        {deals.data ? (
          <>
            With your saved limits, <b>{plural(deals.data.total, "active deal")}</b> {deals.data.total === 1 ? "passes" : "pass"}.
            Muted books never show.
          </>
        ) : (
          "Muted books never show, whatever the limits."
        )}
      </Note>
    </div>
  );
}
