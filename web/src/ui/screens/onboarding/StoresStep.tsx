import { Info, Lightbulb, Lock, TriangleAlert } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Memberships, RegionCode, Settings } from "../../../engine/api";
import { Skeleton, Switch, cx, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import {
  STEP_NUMBER, STORE_LABEL, STORE_MEMBERSHIP, afterStores, availableStores, retailersOf, setupRegion, storesOf, unansweredQuestions,
  unavailableReason, whispersyncTip, type StoreId,
} from "./flow";
import { browserRegion } from "./format";
import { Frame, Hl } from "./Frame";
import { useEngineQuery, useSetup } from "./hooks";
import shared from "./Onboarding.module.css";
import { BlockedCta, Cta, StoreTile, TrustStrip } from "./parts";
import regionStyles from "./Region.module.css";
import { RegionRow } from "./RegionPicker";
import styles from "./Stores.module.css";

const STORE_SUB: Record<StoreId, string> = {
  audible: "Audiobooks",
  kindle: "Ebooks",
  librofm: "Audiobooks",
  chirp: "Audiobooks · no sign-in needed",
  kobo: "eBooks + audiobooks · one sign-in",
};

/**
 * Step 3: where you shop, and which stores to check. The region starts on the app's guess (or the one already saved)
 * and decides which stores can be picked. Membership questions sit under their store and must be answered on purpose.
 */
export function StoresStep() {
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  return settings.data ? <StoresForm settings={settings.data} /> : <StoresLoading />;
}

function StoresLoading() {
  return (
    <Frame step={STEP_NUMBER.stores} back="/setup/sources" title={<>Which <Hl>stores</Hl> should we check?</>}>
      <Skeleton variant="block" count={3} height={64} label="Loading stores" />
    </Frame>
  );
}

function StoresForm({ settings }: { settings: Settings }) {
  const engine = useEngine();
  const navigate = useNavigate();
  const toast = useToast();
  const { save } = useSetup();
  const detected = useMemo(() => browserRegion(), []);
  const connections = useEngineQuery((e) => e.listConnections(), ["connections"]);
  const [region, setRegion] = useState<RegionCode>(() => setupRegion(settings, detected.region));
  // What the reader switched on, kept across region changes so switching back restores it; `active` is what counts.
  const [on, setOn] = useState<Set<StoreId>>(() => new Set(storesOf(settings.trackedRetailers)));
  const [answers, setAnswers] = useState<Partial<Memberships>>(() => ({ ...settings.memberships }));
  const [busy, setBusy] = useState(false);
  const active = availableStores(on, region);
  const regionChanged = region !== settings.region;
  const amazonSignOut = regionChanged && (connections.data ?? []).some((c) => c.provider === "amazon" && c.state === "connected");

  const toggle = (s: StoreId, value: boolean) =>
    setOn((prev) => {
      const next = new Set(prev);
      if (value) next.add(s);
      else next.delete(s);
      return next;
    });
  const answer = (key: keyof Memberships, value: boolean) => setAnswers((a) => ({ ...a, [key]: value }));

  const missing = unansweredQuestions(active, answers);
  const go = async () => {
    if (busy || missing > 0) return;
    setBusy(true);
    try {
      const tracked = retailersOf(active);
      const memberships: Partial<Memberships> = {};
      for (const s of active) {
        const m = STORE_MEMBERSHIP[s];
        if (m) memberships[m.key] = answers[m.key] ?? null;
      }
      const saved = await engine.saveStructuralSettings(regionChanged ? { region, trackedRetailers: tracked } : { trackedRetailers: tracked });
      const step = afterStores(saved);
      await engine.updateSettings({ memberships });
      await save({ step });
      navigate(step === "connect" ? "/setup/connect" : "/setup/ready");
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };

  const anyQuestion = [...active].some((s) => STORE_MEMBERSHIP[s]);
  const tip = whispersyncTip(active, region);

  return (
    <Frame
      step={STEP_NUMBER.stores}
      back="/setup/sources"
      title={
        <>
          Which <Hl>stores</Hl> should we check?
        </>
      }
      actions={
        missing > 0 ? (
          <BlockedCta>
            Answer {missing} {missing === 1 ? "question" : "questions"} to continue
          </BlockedCta>
        ) : (
          <Cta arrow={active.size > 0} onClick={() => void go()} disabled={busy}>
            {active.size ? "Continue" : "Skip, I’ll choose later"}
          </Cta>
        )
      }
      note={null}
    >
      <RegionRow region={region} detected={detected.detected ? detected.region : null} onChange={setRegion} />
      {amazonSignOut && (
        <p className={regionStyles.changed}>
          <TriangleAlert aria-hidden="true" />
          Amazon accounts belong to one country’s store, so this signs you out of Amazon. You can sign in again on the next step.
        </p>
      )}
      <div className={styles.slist}>
        <StoreGroup
          title="Amazon"
          badge
          on={active.has("audible") || active.has("kindle")}
          stores={["audible", "kindle"]}
          isOn={(s) => active.has(s)}
          onToggle={toggle}
          answers={answers}
          onAnswer={answer}
          region={region}
        />
        {(["librofm", "chirp", "kobo"] as const).map((s) => (
          <StoreGroup
            key={s}
            on={active.has(s)}
            stores={[s]}
            isOn={(x) => active.has(x)}
            onToggle={toggle}
            answers={answers}
            onAnswer={answer}
            region={region}
          />
        ))}
      </div>
      {anyQuestion && (
        <p className={shared.hint}>
          <Info aria-hidden="true" />
          So we don’t show deals you already get free.
        </p>
      )}
      {tip && <WhispersyncTip kind={tip} onAddKindle={() => toggle("kindle", true)} />}
      {/* In the page, not pinned: pinned, it made the phone footer tall enough to cover the tip above it. */}
      <div className={styles.trustInline}>
        <TrustStrip />
      </div>
    </Frame>
  );
}

/**
 * Whispersync, for someone who has never heard of it: Audible sells a book's narration as a cheap add-on to people who
 * own its Kindle ebook, and pricing counts that in only when both stores are on.
 */
function WhispersyncTip({ kind, onAddKindle }: { kind: "add_kindle" | "both"; onAddKindle: () => void }) {
  return (
    <p className={cx(shared.note, styles.tip)}>
      <Lightbulb aria-hidden="true" />
      {kind === "add_kindle" ? (
        <span>
          <b>Turn on Kindle too.</b> If you own a book’s Kindle ebook, Audible sells you the audiobook as an add-on for
          much less than its usual price. Amazon calls this Whispersync. With Kindle on, we can find those cheaper
          audiobooks for you.{" "}
          <button type="button" className={shared.inlineLink} onClick={onAddKindle}>
            Turn on Kindle
          </button>
        </span>
      ) : (
        <span>
          <b>Good pair.</b> If you own a book’s Kindle ebook, Audible sells you the audiobook as an add-on for much less
          than its usual price (Amazon calls this Whispersync). We’ll count that in when we look for deals.
        </span>
      )}
    </p>
  );
}

function StoreGroup({
  title, badge, on, stores, isOn, onToggle, answers, onAnswer, region,
}: {
  title?: string;
  badge?: boolean;
  on: boolean;
  stores: readonly StoreId[];
  isOn: (s: StoreId) => boolean;
  onToggle: (s: StoreId, on: boolean) => void;
  answers: Partial<Memberships>;
  onAnswer: (key: keyof Memberships, value: boolean) => void;
  region: RegionCode;
}) {
  return (
    <div className={styles.storeWrap}>
      <div className={cx(styles.store, on && styles.on, title && styles.grp)}>
        {title && (
          <div className={styles.sgh}>
            <h2 className={styles.gname}>{title}</h2>
            {badge && (
              <span className={styles.onesign}>
                <Lock aria-hidden="true" />
                One sign-in
              </span>
            )}
          </div>
        )}
        {stores.map((s, i) => {
          const reason = unavailableReason(s, region);
          const m = STORE_MEMBERSHIP[s];
          return (
            <div key={s}>
              <div className={cx(styles.srow, i > 0 && styles.sep, reason && styles.off)}>
                <StoreTile kind={s} />
                <span className={styles.nm}>
                  <b>{STORE_LABEL[s]}</b>
                  <span>{reason ?? STORE_SUB[s]}</span>
                </span>
                <Switch
                  hideLabel
                  label={`Check ${STORE_LABEL[s]}`}
                  checked={!reason && isOn(s)}
                  disabled={!!reason}
                  onCheckedChange={(v) => onToggle(s, v)}
                />
              </div>
              {m && !reason && isOn(s) && (
                <YesNo question={m.question} value={answers[m.key] ?? null} onChange={(v) => onAnswer(m.key, v)} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function YesNo({ question, value, onChange }: { question: string; value: boolean | null; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className={cx(styles.q, value === null && styles.qOpen)}>
      <span id={id}>
        <i aria-hidden="true" />
        {question}
      </span>
      <span className={styles.yn} role="radiogroup" aria-labelledby={id}>
        {[true, false].map((v) => (
          <button
            key={String(v)}
            type="button"
            role="radio"
            aria-checked={value === v}
            className={cx(styles.ynb, value === v && styles.ynOn)}
            onClick={() => onChange(v)}
          >
            {v ? "Yes" : "No"}
          </button>
        ))}
      </span>
    </div>
  );
}
