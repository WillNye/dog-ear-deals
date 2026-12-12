import { ChevronDown, CircleCheck, Info, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { MIN_DISCOUNT_BOUNDS, REGION_CURRENCY } from "../../../core";
import type { DealCriteria, Settings } from "../../../engine/api";
import { Chip, cx, Stepper, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { useSettingsData } from "./context";
import c from "./Criteria.module.css";
import {
  CURRENCY_TAG, currencySymbol, formatMoney, formatMoneyShort, majorToMinor, minorToInput, parsePriceInput, plural, QUICK_PRICES,
} from "./format";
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

function CriteriaEditor({ saved }: { saved: Settings }) {
  const engine = useEngine();
  const toast = useToast();
  const region = saved.region;
  const currency = REGION_CURRENCY[region];
  const [pct, setPct] = useState(saved.criteria.minDiscountPct);
  const [priceText, setPriceText] = useState(() => minorToInput(saved.criteria.maxPrice));
  const [saving, setSaving] = useState(false);
  const priceId = useId();
  const errId = useId();
  const priceRef = useRef<HTMLInputElement>(null);
  const discountRef = useRef<HTMLDivElement>(null);

  const priceMinor = parsePriceInput(priceText, currency);
  const priceOk = priceMinor !== null && priceMinor > 0;
  const zero = formatMoney({ amount: 0, currency }, region);
  const last = formatMoney(saved.criteria.maxPrice, region);

  // What would be saved now: the typed price when it's valid, otherwise the discount alone with the old price.
  const next: DealCriteria = {
    minDiscountPct: pct,
    maxPrice: priceOk ? { amount: priceMinor, currency } : saved.criteria.maxPrice,
  };
  const nextRef = useRef(next);
  const savedRef = useRef(saved.criteria);
  const toastRef = useRef(toast);
  useEffect(() => {
    nextRef.current = next;
    savedRef.current = saved.criteria;
    toastRef.current = toast;
  });
  const pendingKey = `${next.minDiscountPct}|${next.maxPrice.amount}|${next.maxPrice.currency}`;
  const dirty = !sameCriteria(next, saved.criteria);

  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => {
      const prev = savedRef.current;
      const criteria = nextRef.current;
      const toast = toastRef.current;
      setSaving(true);
      engine
        .updateSettings({ criteria })
        .then(
          () => {
            const parts: string[] = [];
            if (criteria.minDiscountPct !== prev.minDiscountPct) parts.push(`at least ${criteria.minDiscountPct}% off`);
            if (criteria.maxPrice.amount !== prev.maxPrice.amount) parts.push(`under ${formatMoneyShort(criteria.maxPrice, region)}`);
            toast.show({
              message: `Saved · deals ${parts.join(", ")}`,
              action: {
                label: "Undo",
                onAction: () => {
                  setPct(prev.minDiscountPct);
                  setPriceText(minorToInput(prev.maxPrice));
                  engine.updateSettings({ criteria: prev }).catch(() => {
                    toast.show({ message: "We couldn't undo that. Set it back by hand.", tone: "warn" });
                  });
                },
              },
            });
          },
          () => toast.show({ message: "We couldn't save your criteria. Try again.", tone: "warn" }),
        )
        .finally(() => setSaving(false));
    }, SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [pendingKey, dirty, engine, region]);

  const deals = useEngineQuery(
    (e) => e.deals({ mode: "all", sort: "discount", dir: "desc", window: { offset: 0, limit: 1 } }),
    ["settings", "prices", "tbr", "prefs", "runs"],
  );

  const pctText = `${pct}%`;
  const priceShown = priceOk ? formatMoneyShort({ amount: priceMinor, currency }, region) : `${currencySymbol(region)}${priceText || "0"}`;
  const discountSavedOnly = !priceOk && pct === saved.criteria.minDiscountPct;

  return (
    <div className={c.wrap}>
      <div className={s.fw}>
        <div className={c.sent}>
          Show me deals at least{" "}
          <button
            type="button"
            className={c.tok}
            aria-label={`Minimum discount ${pctText}. Change`}
            onClick={() => discountRef.current?.querySelector("button")?.focus()}
          >
            {pctText}
            <ChevronDown aria-hidden="true" />
          </button>{" "}
          off and under{" "}
          <button
            type="button"
            className={cx(c.tok, !priceOk && c.tokBad)}
            aria-label={`Maximum price ${priceOk ? priceShown : "not set"}. Change`}
            onClick={() => priceRef.current?.focus()}
          >
            <span className="tnum">{priceShown}</span>
            {priceOk ? <ChevronDown aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
          </button>
          .
          <p className={c.hint} aria-live="polite">
            {saving ? <LoaderCircle aria-hidden="true" style={{ color: "var(--muted)" }} /> : <CircleCheck aria-hidden="true" />}
            <span>
              {saving
                ? "Saving…"
                : !priceOk
                  ? discountSavedOnly
                    ? "Discount saved. Fix the price to save it too."
                    : "Fix the price to save it."
                  : dirty
                    ? "Saving in a moment…"
                    : "Saved. Changes save as you go."}
            </span>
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
        <div className={c.quick} role="group" aria-label="Quick discounts">
          {QUICK_DISCOUNTS.map((v) => (
            <Chip key={v} selected={pct === v} onClick={() => setPct(v)}>
              {v}%
            </Chip>
          ))}
        </div>
      </div>

      <div className={cx(c.ed, !priceOk && c.edBad)}>
        <div className={c.eh}>
          <label htmlFor={priceId}>Maximum price</label>
          <span>in {CURRENCY_TAG[currency]} · your region</span>
        </div>
        <div className={cx(c.fld, !priceOk && c.fldBad)}>
          <span className={c.cur} aria-hidden="true">
            {currencySymbol(region)}
          </span>
          <input
            ref={priceRef}
            id={priceId}
            inputMode={currency === "JPY" ? "numeric" : "decimal"}
            autoComplete="off"
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
            aria-invalid={!priceOk}
            aria-describedby={!priceOk ? errId : undefined}
          />
          <span className={c.unit}>{currency}</span>
        </div>
        {!priceOk && (
          <div className={c.emsg} id={errId} role="alert">
            <TriangleAlert aria-hidden="true" />
            <div>
              Enter a price above {zero}.<span>Your last limit, {last}, still applies until then.</span>
            </div>
          </div>
        )}
        <div className={c.quick} role="group" aria-label="Quick prices">
          {QUICK_PRICES[currency].map((v) => {
            const amount = majorToMinor(v, currency);
            return (
              <Chip key={v} selected={priceOk && priceMinor === amount} onClick={() => setPriceText(String(v))}>
                {formatMoneyShort({ amount, currency }, region)}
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
