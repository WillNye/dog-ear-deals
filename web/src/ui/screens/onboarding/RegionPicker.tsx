import { Globe, Info } from "lucide-react";
import { useState } from "react";
import { REGION_CURRENCY } from "../../../core";
import type { RegionCode } from "../../../engine/api";
import { Button, Sheet, cx } from "../../components";
import { REGION_OPTIONS, currencySymbol, regionName } from "./format";
import styles from "./Region.module.css";

/**
 * "Shopping in the US · prices in $" with Change, at the top of the stores step. The region decides which stores can
 * be checked and the currency, so it sits right above the store toggles it changes.
 */
export function RegionRow({
  region, detected, onChange,
}: {
  region: RegionCode;
  /** The browser's region, marked in the sheet; null when it couldn't be told. */
  detected: RegionCode | null;
  onChange: (r: RegionCode) => void;
}) {
  const [open, setOpen] = useState(false);
  const currency = REGION_CURRENCY[region];
  return (
    <>
      <div className={styles.region}>
        <span className={styles.icon} aria-hidden="true">
          <Globe />
        </span>
        <span className={styles.text}>
          Shopping in <b>{regionName(region)}</b>
          <br />
          <span className="tnum">
            prices in <b>{currencySymbol(currency, region)}</b> · {currency}
          </span>
        </span>
        <Button size="sm" variant="tint" onClick={() => setOpen(true)} aria-label={`Change region, now ${regionName(region)}`}>
          Change
        </Button>
      </div>
      <RegionSheet
        open={open}
        onOpenChange={setOpen}
        value={region}
        detected={detected}
        onPick={(r) => {
          onChange(r);
          setOpen(false);
        }}
      />
    </>
  );
}

function RegionSheet({
  open, onOpenChange, value, detected, onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: RegionCode;
  detected: RegionCode | null;
  onPick: (r: RegionCode) => void;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Where do you shop?"
      description="We’ll show prices in your currency and only the stores that sell there."
    >
      <div className={styles.rlist} role="radiogroup" aria-label="Region">
        {REGION_OPTIONS.map((o) => {
          const currency = REGION_CURRENCY[o.code];
          const on = o.code === value;
          return (
            <button
              key={o.code}
              type="button"
              role="radio"
              aria-checked={on}
              className={cx(styles.rrow, on && styles.rrowOn)}
              onClick={() => onPick(o.code)}
            >
              <span className={cx(styles.rd, on && styles.rdOn)} aria-hidden="true" />
              <span className={styles.rname}>
                {o.label}
                {o.code === detected && <small>Detected from your browser</small>}
              </span>
              <span className={styles.cc}>
                <b>{currencySymbol(currency, o.code)}</b>
                {currency}
              </span>
            </button>
          );
        })}
      </div>
      <p className={styles.shnote}>
        <Info aria-hidden="true" />
        Pick the store you buy from, not where you live. You can change this later in Settings.
      </p>
    </Sheet>
  );
}
