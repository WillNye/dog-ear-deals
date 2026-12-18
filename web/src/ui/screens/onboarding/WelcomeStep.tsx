import { Globe, Info } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { REGION_CURRENCY } from "../../../core";
import type { RegionCode } from "../../../engine/api";
import { Button, Cover, Sheet, Skeleton, Stamp, cx, useToast, formatMoney } from "../../components";
import { useEngine } from "../../engine/provider";
import { STORE_ORDER, storeAvailable } from "./flow";
import { REGION_OPTIONS, browserRegion, currencySymbol, regionName } from "./format";
import { Frame, Hl } from "./Frame";
import { useDevice, useEngineQuery } from "./hooks";
import { Cta } from "./parts";
import styles from "./Welcome.module.css";

/** Step 1: what this is, and where you shop. */
export function WelcomeStep() {
  const engine = useEngine();
  const navigate = useNavigate();
  const toast = useToast();
  const device = useDevice();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const detected = useMemo(() => browserRegion(), []);
  const [picked, setPicked] = useState<RegionCode | null>(null);
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);

  const s = settings.data;
  const region: RegionCode = picked ?? (s && s.onboarding.status !== "not_started" ? s.region : detected.region);
  const currency = REGION_CURRENCY[region];

  const go = async () => {
    if (!s || busy) return;
    setBusy(true);
    try {
      if (region !== s.region) await engine.saveStructuralSettings({ region });
      await engine.updateSettings({ onboarding: { status: "in_progress", step: "sources" } });
      navigate("/setup/sources");
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };

  return (
    <Frame
      step={1}
      back={null}
      before={<Hero region={region} />}
      title={
        <>
          Deals on your <Hl>TBR</Hl>.<br />
          Nothing else.
        </>
      }
      lede={`Tell us what you want to read. We’ll watch Audible, Kindle, Libro.fm, Chirp and Kobo and show you only price drops on those books. Everything stays on this ${device}.`}
      navExtra={
        <button type="button" className={styles.regionChip} onClick={() => setSheet(true)}>
          <Globe aria-hidden="true" />
          <span className="tnum">
            Shopping in {regionName(region)} · {currencySymbol(currency, region)}
          </span>
        </button>
      }
      actions={
        <Cta arrow onClick={() => void go()} disabled={!s || busy}>
          Let’s go
        </Cta>
      }
      note={`Everything stays on this ${device}. No account.`}
      className={styles.welcome}
    >
      {s ? (
        <div className={styles.region}>
          <span className={styles.regionIcon} aria-hidden="true">
            <Globe />
          </span>
          <span className={styles.regionText}>
            Shopping in <b>{regionName(region)}</b>
            <br />
            <span className="tnum">
              prices in <b>{currencySymbol(currency, region)}</b> · {currency}
            </span>
          </span>
          <Button size="sm" variant="tint" onClick={() => setSheet(true)} aria-label={`Change region, now ${regionName(region)}`}>
            Change
          </Button>
        </div>
      ) : (
        <Skeleton variant="block" height={56} label="Loading" />
      )}
      <RegionSheet
        open={sheet}
        onOpenChange={setSheet}
        value={region}
        detected={detected.detected ? detected.region : null}
        onPick={(r) => {
          setPicked(r);
          setSheet(false);
        }}
      />
    </Frame>
  );
}

/** A dog-eared catalog page holding three covers and a price sticker. Decorative. */
function Hero({ region }: { region: RegionCode }) {
  const currency = REGION_CURRENCY[region];
  const zeroDigits = currency === "JPY";
  const price = formatMoney({ amount: zeroDigits ? 500 : 499, currency }, region);
  const list = formatMoney({ amount: zeroDigits ? 1800 : 1799, currency }, region);
  const stores = STORE_ORDER.filter((s) => storeAvailable(s, region)).length;
  return (
    <div className={styles.hero} aria-hidden="true">
      <div className={styles.pageWrap}>
        <div className={styles.page} />
      </div>
      <span className={styles.pill}>
        <span className={styles.dot} />
        Watching {stores} stores
      </span>
      <Cover title="Notes from the Last Ferry" author="Priya Raman" width={96} className={cx(styles.c, styles.c1)} />
      <Cover title="Salt & Static" author="J. R. Whitlock" width={112} className={cx(styles.c, styles.c2)} />
      <Cover title="The Quiet Orchard" author="Hana Sato" width={96} className={cx(styles.c, styles.c3)} />
      <div className={styles.sticker}>
        <span className="tnum">{price}</span>
        <Stamp kind="discount">72% off</Stamp>
        <s className="tnum">{list}</s>
      </div>
    </div>
  );
}

export function RegionSheet({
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
