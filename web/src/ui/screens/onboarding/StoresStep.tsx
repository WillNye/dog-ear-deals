import { Info, Lightbulb, Lock } from "lucide-react";
import { useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Memberships, RegionCode, Settings } from "../../../engine/api";
import { Skeleton, Switch, cx, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import {
  STORE_LABEL, STORE_MEMBERSHIP, afterStores, importQueue, retailersOf, storeAvailable, storeOf, storesOf, unansweredQuestions,
  unavailableReason, type StoreId,
} from "./flow";
import { Frame, Hl } from "./Frame";
import { useEngineQuery, useSetup } from "./hooks";
import shared from "./Onboarding.module.css";
import { BlockedCta, Cta, StoreTile, TrustStrip } from "./parts";
import styles from "./Stores.module.css";

const STORE_SUB: Record<StoreId, string> = {
  audible: "Audiobooks",
  kindle: "Ebooks",
  librofm: "Audiobooks",
  chirp: "Audiobooks · no sign-in needed",
  kobo: "eBooks + audiobooks · one sign-in",
};

function initialOn(s: Settings): Set<StoreId> {
  const on = new Set(storesOf(s.trackedRetailers));
  for (const p of s.onboarding.sourcesPicked) {
    if (p === "audible" || p === "librofm" || p === "chirp" || p === "kobo_ebook") on.add(storeOf(p));
  }
  for (const st of [...on]) if (!storeAvailable(st, s.region)) on.delete(st);
  return on;
}

/** Step 4: which stores to check. Membership questions sit under their store and must be answered on purpose. */
export function StoresStep() {
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  return settings.data ? <StoresForm settings={settings.data} /> : <StoresLoading />;
}

function StoresLoading() {
  return (
    <Frame step={4} back="/setup/sources" title={<>Which <Hl>stores</Hl> should we check?</>}>
      <Skeleton variant="block" count={3} height={64} label="Loading stores" />
    </Frame>
  );
}

function StoresForm({ settings }: { settings: Settings }) {
  const engine = useEngine();
  const navigate = useNavigate();
  const toast = useToast();
  const { save } = useSetup();
  const [on, setOn] = useState<Set<StoreId>>(() => initialOn(settings));
  const [answers, setAnswers] = useState<Partial<Memberships>>(() => ({ ...settings.memberships }));
  const [busy, setBusy] = useState(false);
  const region = settings.region;

  const toggle = (s: StoreId, value: boolean) =>
    setOn((prev) => {
      const next = new Set(prev);
      if (value) next.add(s);
      else next.delete(s);
      return next;
    });
  const answer = (key: keyof Memberships, value: boolean) => setAnswers((a) => ({ ...a, [key]: value }));

  const missing = unansweredQuestions(on, answers);
  const go = async () => {
    if (busy || missing > 0) return;
    setBusy(true);
    try {
      const tracked = retailersOf(on);
      const memberships: Partial<Memberships> = {};
      for (const s of on) {
        const m = STORE_MEMBERSHIP[s];
        if (m) memberships[m.key] = answers[m.key] ?? null;
      }
      const saved = await engine.saveStructuralSettings({ trackedRetailers: tracked });
      const step = afterStores(saved);
      await engine.updateSettings({ memberships });
      await save({ step });
      navigate(step === "connect" ? "/setup/connect" : "/setup/ready");
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };

  const imports = importQueue(settings.onboarding.sourcesPicked);
  const back = imports.length ? `/setup/import/${imports[imports.length - 1]}` : "/setup/sources";
  const anyQuestion = [...on].some((s) => STORE_MEMBERSHIP[s]);
  const tip = on.has("audible") && !on.has("kindle") && storeAvailable("kindle", region);

  return (
    <Frame
      step={4}
      back={back}
      title={
        <>
          Which <Hl>stores</Hl> should we check?
        </>
      }
      pinned={
        <>
          <div className={shared.perfPlain} aria-hidden="true" />
          <div className={styles.trustGap}>
            <TrustStrip />
          </div>
        </>
      }
      actions={
        missing > 0 ? (
          <BlockedCta>
            Answer {missing} {missing === 1 ? "question" : "questions"} to continue
          </BlockedCta>
        ) : (
          <Cta arrow={on.size > 0} onClick={() => void go()} disabled={busy}>
            {on.size ? "Continue" : "Skip, I’ll choose later"}
          </Cta>
        )
      }
      note={null}
    >
      <div className={styles.slist}>
        <StoreGroup
          title="Amazon"
          badge
          on={on.has("audible") || on.has("kindle")}
          stores={["audible", "kindle"]}
          isOn={(s) => on.has(s)}
          onToggle={toggle}
          answers={answers}
          onAnswer={answer}
          region={region}
        />
        {(["librofm", "chirp", "kobo"] as const).map((s) => (
          <StoreGroup
            key={s}
            on={on.has(s)}
            stores={[s]}
            isOn={(x) => on.has(x)}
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
      {tip && (
        <p className={cx(shared.note, styles.tip)}>
          <Lightbulb aria-hidden="true" />
          <span>
            <b>Add Kindle too.</b> Owning the ebook can make the audiobook much cheaper.
          </span>
        </p>
      )}
    </Frame>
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
