import { Check, CircleDollarSign, Globe, History, PlugZap, StoreIcon, X } from "lucide-react";
import { useId } from "react";
import { PROVIDER_LABEL, REGION_CURRENCY, REGION_LABEL, REGIONS } from "../../../core";
import type { ProviderCode, RegionCode } from "../../../engine/api";
import { cx } from "../../components";
import { useSettingsData } from "./context";
import { effective, updateDraft, useDraft } from "./draft";
import { formatMoney } from "../onboarding/format";
import { CURRENCY_NAME } from "./format";
import r from "./Region.module.css";
import s from "./Settings.module.css";
import { PROVIDER_ORDER, providerSellsIn, retailerList, unavailableReason } from "./storeInfo";
import { JobNotice, useActiveJob } from "./JobGuard";
import { AMAZON_REGION_COPY, KEEP_PRICES_COPY, priceHistoryLine } from "./SaveChanges";
import { Group, GroupLabel, LoadError, LoadingGroups, Note, radioGroupKeys, SectionHeader, UnsavedTag } from "./ui";
import { useEngineQuery } from "./useEngineData";

const PROVIDER_FORMATS: Record<ProviderCode, string> = {
  amazon: "Audible + Kindle",
  chirp: "Audiobooks",
  kobo: "eBooks + audiobooks",
  librofm: "Audiobooks",
};

function pickRegion(region: RegionCode) {
  updateDraft((d) => ({ ...d, region }));
}

/** Region: where you shop. A change waits for Save and says what it does first (Amazon, stores, currency). */
export function RegionPage() {
  const { settings, connections } = useSettingsData();
  const draft = useDraft();
  const saved = settings.data;
  const target = saved ? effective(saved, draft).region : null;
  const changing = !!saved && target !== saved.region;
  const preview = useEngineQuery(
    async (e) => (changing && target ? { target, preview: await e.previewStructuralChange({ region: target }) } : null),
    ["settings", "connections"],
    changing ? target ?? "" : "",
  );
  const job = useActiveJob();
  const labelId = useId();

  const header = (
    <SectionHeader
      title="Region"
      lede="Where you shop. It decides which stores we can check, and the currency for prices and your deal criteria."
    />
  );
  if (settings.error) {
    return (
      <>
        {header}
        <LoadError what="your region" onRetry={settings.reload} />
      </>
    );
  }
  if (!saved || !target) {
    return (
      <>
        {header}
        <LoadingGroups groups={2} label="Loading region" />
      </>
    );
  }

  const amazonConnected = connections.data?.some((c) => c.provider === "amazon" && c.state !== "disconnected") ?? false;
  // Only the answer for the region now picked: a slow answer for the previous pick is never shown under this one.
  const p = changing && preview.data?.target === target ? preview.data.preview : null;
  const previewFailed = changing && !p && !!preview.error;
  const keys = radioGroupKeys(REGIONS, target, pickRegion);

  return (
    <div className={r.wrap}>
      {header}
      {changing && (
        <div className={s.fw}>
          <div className={r.impact} role="status">
            <b className={r.impactTitle}>Switching to {REGION_LABEL[target]}</b>
            {previewFailed ? (
              <p className={r.impactLine}>
                We couldn't check what this change does.{" "}
                <button type="button" className={r.retry} onClick={preview.reload}>
                  Try again
                </button>
              </p>
            ) : !p ? (
              <p className={r.impactLine}>Checking what changes…</p>
            ) : (
              <ul className={r.impactList}>
                {p.amazonReconnect && (
                  <li>
                    <PlugZap aria-hidden="true" />
                    <span>
                      <b>You'll need to reconnect Amazon.</b> {AMAZON_REGION_COPY}
                    </span>
                  </li>
                )}
                {p.untracked.length > 0 && (
                  <li>
                    <StoreIcon aria-hidden="true" />
                    <span>
                      <b>We'll stop checking {retailerList(p.untracked)}.</b> {p.untracked.length === 1 ? "It doesn't" : "They don't"}{" "}
                      sell in {REGION_LABEL[target]}.{" "}
                      {p.untracked.map((u) => priceHistoryLine(u)).join(" ")}
                    </span>
                  </li>
                )}
                {p.criteria.maxPrice.currency !== saved.criteria.maxPrice.currency && (
                  <li>
                    <CircleDollarSign aria-hidden="true" />
                    <span>
                      <b>Prices switch to {CURRENCY_NAME[REGION_CURRENCY[target]]}.</b> Your price limit becomes{" "}
                      {formatMoney(p.criteria.maxPrice, target)} (was {formatMoney(saved.criteria.maxPrice, saved.region)}).
                    </span>
                  </li>
                )}
                <li>
                  <History aria-hidden="true" />
                  <span>
                    {KEEP_PRICES_COPY}
                    {!p.amazonReconnect && p.untracked.length === 0 && p.criteria.maxPrice.currency === saved.criteria.maxPrice.currency
                      ? " Nothing else changes. Save to switch."
                      : ""}
                  </span>
                </li>
              </ul>
            )}
            <JobNotice active={job} />
          </div>
        </div>
      )}

      <GroupLabel id={labelId}>Where you shop</GroupLabel>
      <Group>
        <div role="radiogroup" aria-labelledby={labelId} onKeyDown={keys.onKeyDown}>
          {REGIONS.map((code, i) => {
            const selected = code === target;
            return (
              <button
                key={code}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={keys.tabIndex(i)}
                className={cx(s.row, r.option, selected && r.selected)}
                onClick={() => pickRegion(code)}
              >
                <span className={s.ri} aria-hidden="true">
                  <Globe />
                </span>
                <span className={s.rt}>
                  <b>{REGION_LABEL[code]}</b>
                  <span>Prices in {CURRENCY_NAME[REGION_CURRENCY[code]]}</span>
                </span>
                {selected && changing && <UnsavedTag />}
                {selected && <Check className={r.check} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </Group>

      <GroupLabel>Stores in {REGION_LABEL[target]}</GroupLabel>
      <Group>
        {PROVIDER_ORDER.map((provider) => {
          const ok = providerSellsIn(provider, target);
          return (
            <div key={provider} className={s.row}>
              <span className={cx(s.ri, ok ? r.okIcon : r.noIcon)} aria-hidden="true">
                {ok ? <Check /> : <X />}
              </span>
              <span className={s.rt}>
                <b>{PROVIDER_LABEL[provider]}</b>
                <span className={r.wrapText}>
                  {ok ? `${PROVIDER_FORMATS[provider]} · sells here` : unavailableReason(provider, target)}
                </span>
              </span>
            </div>
          );
        })}
      </Group>
      <Note icon={<PlugZap />}>
        {amazonConnected
          ? "Changing region signs you out of Amazon and removes Dog-Ear Deals from your Amazon devices if Amazon lets us, so you'll reconnect it after you save. Region changes wait for Save."
          : "Region changes wait for Save. If you connect Amazon later, it uses this region's store."}
      </Note>
    </div>
  );
}
