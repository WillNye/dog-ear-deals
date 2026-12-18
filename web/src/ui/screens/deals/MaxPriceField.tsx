import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { CurrencyCode, Minor, RegionCode } from "../../../engine/api";
import { cx, formatMoney } from "../../components";
import { currencySymbol } from "../onboarding/format";
import styles from "./DealsScreen.module.css";
import { maxPriceLimit, maxPriceText, parseMaxPrice } from "./params";

/** How long typing pauses before the max price goes into the URL. */
export const MAX_PRICE_DEBOUNCE_MS = 500;

export interface MaxPriceState {
  text: string;
  setText: (text: string) => void;
  /** Puts what's typed into the URL now (Enter, leaving the field), skipping the debounce. */
  commit: () => void;
  /** What's typed can't be a max price; the URL keeps the last good one. */
  invalid: boolean;
  /** "Enter an amount up to $500." */
  error: string;
  errorId: string;
}

/**
 * The max-price field's state: the text follows the URL (Back, Clear filters), and a valid amount, or an empty field
 * (any price), goes into the URL once typing pauses. `onChange` gets minor units or null.
 */
export function useMaxPrice(value: Minor | null, currency: CurrencyCode, region: RegionCode, onChange: (max: Minor | null) => void): MaxPriceState {
  const [text, setText] = useState(() => maxPriceText(value, currency));
  const [seen, setSeen] = useState({ value, currency });
  if (seen.value !== value || seen.currency !== currency) {
    // The URL (or the region) changed under us. Keep what's typed if it already means the same amount.
    setSeen({ value, currency });
    const typed = parseMaxPrice(text, currency);
    if (typed !== value) setText(maxPriceText(value, currency));
  }
  const parsed = parseMaxPrice(text, currency);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const pending = parsed !== "invalid" && parsed !== value;
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => onChangeRef.current(parsed), MAX_PRICE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [pending, parsed]);
  const errorId = useId();
  return {
    text,
    setText,
    commit: () => {
      if (pending) onChangeRef.current(parsed);
    },
    invalid: parsed === "invalid",
    error: `Enter an amount up to ${formatMoney({ amount: maxPriceLimit(currency), currency }, region, { whole: true })}.`,
    errorId,
  };
}

export interface MaxPriceFieldProps {
  state: MaxPriceState;
  currency: CurrencyCode;
  region: RegionCode;
  className?: string;
}

/** "Max price $ [   ]": a free-form, currency-aware maximum price in the filter row. Empty means any price. */
export function MaxPriceField({ state, currency, region, className }: MaxPriceFieldProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const symbol = currencySymbol(currency, region);
  const set = state.text.trim() !== "";
  return (
    <div className={cx(styles.maxPrice, set && !state.invalid && styles.maxPriceOn, state.invalid && styles.maxPriceBad, className)}>
      <label htmlFor={id} className={styles.maxPriceLabel}>
        Max price
      </label>
      <span className={styles.maxPriceSymbol} aria-hidden="true">
        {symbol}
      </span>
      <input
        ref={input}
        id={id}
        className={styles.maxPriceInput}
        inputMode={currency === "JPY" ? "numeric" : "decimal"}
        autoComplete="off"
        enterKeyHint="done"
        placeholder="Any"
        value={state.text}
        onChange={(e) => state.setText(e.target.value)}
        onBlur={state.commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") state.commit();
          if (e.key === "Escape" && state.text) {
            e.preventDefault();
            state.setText("");
          }
        }}
        aria-invalid={state.invalid || undefined}
        aria-describedby={state.invalid ? state.errorId : undefined}
        size={5}
      />
      {set && (
        <button
          type="button"
          className={styles.maxPriceClear}
          aria-label="Clear max price"
          onClick={() => {
            state.setText("");
            input.current?.focus();
          }}
        >
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** The field's error, outside the (sideways-scrolling) filter row so nothing clips it. */
export function MaxPriceError({ state, className }: { state: MaxPriceState; className?: string }) {
  if (!state.invalid) return null;
  return (
    <p id={state.errorId} className={cx(styles.maxPriceError, className)} role="alert">
      {state.error}
    </p>
  );
}
