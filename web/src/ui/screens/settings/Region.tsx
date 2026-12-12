import { Check, CircleDollarSign, Globe, PlugZap, StoreIcon, X } from "lucide-react";
import { PROVIDER_LABEL, REGION_CURRENCY, REGION_LABEL, REGIONS } from "../../../core";
import type { ProviderCode, RegionCode } from "../../../engine/api";
import { cx } from "../../components";
import { useSettingsData } from "./context";
import { effective, updateDraft, useDraft } from "./draft";
import { CURRENCY_NAME, formatMoney } from "./format";
import r from "./Region.module.css";
import s from "./Settings.module.css";
import { PROVIDER_ORDER, providerSellsIn, retailerList, unavailableReason } from "./storeInfo";
import { Group, GroupLabel, LoadError, LoadingGroups, Note, SectionHeader, UnsavedTag } from "./ui";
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
    (e) => (changing && target ? e.previewStructuralChange({ region: target }) : Promise.resolve(null)),
    ["settings", "connections"],
    changing ? target ?? "" : "",
  );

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
  const p = changing ? preview.data : null;

  return (
    <div className={r.wrap}>
      {header}
      {changing && (
        <div className={s.fw}>
          <div className={r.impact} role="status">
            <b className={r.impactTitle}>Switching to {REGION_LABEL[target]}</b>
            {!p ? (
              <p className={r.impactLine}>Checking what changes…</p>
            ) : (
              <ul className={r.impactList}>
                {p.amazonReconnect && (
                  <li>
                    <PlugZap aria-hidden="true" />
                    <span>
                      <b>You'll need to reconnect Amazon.</b> Amazon accounts belong to one country's store, so saving signs
                      you out of Amazon.
                    </span>
                  </li>
                )}
                {p.untracked.length > 0 && (
                  <li>
                    <StoreIcon aria-hidden="true" />
                    <span>
                      <b>We'll stop checking {retailerList(p.untracked)}.</b> {p.untracked.length === 1 ? "It doesn't" : "They don't"}{" "}
                      sell in {REGION_LABEL[target]}.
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
                {!p.amazonReconnect && p.untracked.length === 0 && p.criteria.maxPrice.currency === saved.criteria.maxPrice.currency && (
                  <li>
                    <Check aria-hidden="true" />
                    <span>Nothing else changes. Save to switch.</span>
                  </li>
                )}
              </ul>
            )}
          </div>
        </div>
      )}

      <GroupLabel id="region-label">Where you shop</GroupLabel>
      <Group>
        <div role="radiogroup" aria-labelledby="region-label">
          {REGIONS.map((code) => {
            const selected = code === target;
            return (
              <button
                key={code}
                type="button"
                role="radio"
                aria-checked={selected}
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
          ? "Changing region signs you out of Amazon, so you'll reconnect it after you save. Region changes wait for Save."
          : "Region changes wait for Save. If you connect Amazon later, it uses this region's store."}
      </Note>
    </div>
  );
}
