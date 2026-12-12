import { Info, Lock, TriangleAlert } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { PROVIDER_LABEL, PROVIDER_RETAILERS, RETAILER_FORMAT, RETAILER_LABEL } from "../../../core";
import type { ConnectionView, ProviderCode, RetailerCode, Settings } from "../../../engine/api";
import { Button, cx, Sheet, Switch, useIsDesktop, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { ConnectSheet } from "./ConnectSheets";
import { useSettingsData } from "./context";
import { effective, updateDraft, useDraft, type Effective } from "./draft";
import s from "./Settings.module.css";
import st from "./Stores.module.css";
import {
  CHIRP_WISHLIST_NOTE, CHIRP_WISHLIST_SIGN_IN, MEMBERSHIP_LABEL, PROVIDER_ORDER, RETAILER_MEMBERSHIP, providerSellsIn, regionShort, retailerList, sellsIn,
  unavailableReason, type MembershipKey,
} from "./storeInfo";
import { LoadError, LoadingGroups, radioGroupKeys, SectionHeader, StatusPill, UnsavedTag, type PillState } from "./ui";

const PROVIDER_SUB: Record<ProviderCode, string> = {
  amazon: "Audible + Kindle · one shared sign-in",
  kobo: "eBooks + audiobooks · one shared sign-in",
  librofm: "Audiobooks",
  chirp: "Audiobooks",
};

/** Stores & connections (mockup 00 right column and 02): track toggles, memberships, sign-ins. Waits for Save. */
export function StoresPage() {
  const { settings, connections } = useSettingsData();
  const draft = useDraft();
  const desktop = useIsDesktop();
  const [howOpen, setHowOpen] = useState(false);
  const [connecting, setConnecting] = useState<ProviderCode | null>(null);
  const [fromShare, setFromShare] = useState(false);
  const [disconnecting, setDisconnecting] = useState<ProviderCode | null>(null);

  // `?connect=<provider>` opens that store's sign-in at once (every Reconnect link, and the Android share landing with
  // `&share=1`). The parameters leave the URL straight away, so Back and a reload don't reopen it.
  const [params, setParams] = useSearchParams();
  const linked = params.get("connect");
  const linkKey = linked ? `${linked}|${params.get("share") ?? ""}` : null;
  const [seenLink, setSeenLink] = useState<string | null>(null);
  if (linkKey !== seenLink) {
    setSeenLink(linkKey);
    if (linked && (PROVIDER_ORDER as readonly string[]).includes(linked)) {
      setConnecting(linked as ProviderCode);
      setFromShare(params.get("share") === "1");
    }
  }
  useEffect(() => {
    if (!linked) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete("connect");
        next.delete("share");
        return next;
      },
      { replace: true },
    );
  }, [linked, setParams]);

  const header = (
    <SectionHeader
      title="Stores & connections"
      lede="Turn a store on to check its prices. Connecting also hides books you already own."
    />
  );
  if (settings.error || connections.error) {
    return (
      <>
        {header}
        <LoadError what="your stores" onRetry={() => {
          settings.reload();
          connections.reload();
        }} />
      </>
    );
  }
  if (!settings.data || !connections.data) {
    return (
      <>
        {header}
        <LoadingGroups groups={3} label="Loading stores" />
      </>
    );
  }

  const saved = settings.data;
  const eff = effective(saved, draft);
  const byProvider = new Map(connections.data.map((c) => [c.provider, c]));
  const card = (p: ProviderCode) => (
    <StoreCard
      key={p}
      provider={p}
      connection={byProvider.get(p)}
      saved={saved}
      eff={eff}
      onConnect={() => setConnecting(p)}
      onDisconnect={() => setDisconnecting(p)}
    />
  );

  return (
    <>
      {header}
      <div className={cx(s.relay, st.relay)}>
        <span className={s.relayIcon} aria-hidden="true">
          <Lock />
        </span>
        <span style={{ flex: 1 }}>
          <b>Your sign-ins are stored on this device.</b> They're sent through our relay to the retailer when needed, and
          never stored or logged.{" "}
          {!desktop && (
            <button type="button" className={s.linkBtn} onClick={() => setHowOpen(true)}>
              How this works
            </button>
          )}
        </span>
        {desktop && (
          <button type="button" className={s.linkBtn} onClick={() => setHowOpen(true)}>
            How this works
          </button>
        )}
      </div>
      {desktop ? (
        <div className={st.cols}>
          <div className={st.col}>{PROVIDER_ORDER.slice(0, 2).map(card)}</div>
          <div className={st.col}>{PROVIDER_ORDER.slice(2).map(card)}</div>
        </div>
      ) : (
        <div className={st.cols}>{PROVIDER_ORDER.map(card)}</div>
      )}

      <HowItWorksSheet open={howOpen} onOpenChange={setHowOpen} />
      <ConnectSheet
        provider={connecting}
        connection={connecting ? byProvider.get(connecting) : undefined}
        chirpWishlist
        onClose={() => {
          setConnecting(null);
          setFromShare(false);
        }}
        fromShare={fromShare}
        onSharedRead={() => setFromShare(false)}
      />
      <DisconnectSheet provider={disconnecting} onClose={() => setDisconnecting(null)} />
    </>
  );
}

function setTracked(eff: Effective, retailer: RetailerCode, on: boolean) {
  updateDraft((d) => ({
    ...d,
    tracked: on ? [...eff.tracked.filter((r) => r !== retailer), retailer] : eff.tracked.filter((r) => r !== retailer),
  }));
}

function setMembership(key: MembershipKey, value: boolean) {
  updateDraft((d) => ({ ...d, memberships: { ...d.memberships, [key]: value } }));
}

interface StoreCardProps {
  provider: ProviderCode;
  connection: ConnectionView | undefined;
  saved: Settings;
  eff: Effective;
  onConnect: () => void;
  onDisconnect: () => void;
}

function StoreCard({ provider, connection, saved, eff, onConnect, onDisconnect }: StoreCardProps) {
  const titleId = useId();
  const retailers = PROVIDER_RETAILERS[provider];
  const available = providerSellsIn(provider, eff.region);
  const state = connection?.state ?? "disconnected";
  const anyTracked = retailers.some((r) => eff.tracked.includes(r) && sellsIn(r, eff.region));
  const pendingSignIn = connection?.pending != null;
  const anonymousChirp = provider === "chirp" && state !== "connected";

  let pill: [PillState, string];
  let action: ReactNode = null;
  if (!available) {
    pill = ["na", `Not in ${regionShort(eff.region)}`];
    // A sign-in kept from another region can still be forgotten.
    if (state !== "disconnected") {
      action = (
        <Button size="sm" className={st.actionSoft} onClick={onDisconnect}>
          Disconnect
        </Button>
      );
    }
  } else if (state === "connected") {
    pill = ["ok", "Connected"];
    action = (
      <Button size="sm" className={st.actionSoft} onClick={onDisconnect}>
        Disconnect
      </Button>
    );
  } else if (state === "expired") {
    pill = ["warn", "Sign-in expired"];
    action = (
      <Button size="sm" variant="primary" onClick={onConnect}>
        Reconnect
      </Button>
    );
  } else {
    pill = ["off", "Not connected"];
    action = (
      <Button size="sm" variant={anyTracked ? "primary" : "secondary"} className={anyTracked ? undefined : st.actionSoft} onClick={onConnect}>
        {pendingSignIn ? "Finish connecting" : "Connect"}
      </Button>
    );
  }

  const sub = !available
    ? unavailableReason(provider, eff.region)
    : anonymousChirp
      ? "Audiobooks · prices work without a sign-in"
      : PROVIDER_SUB[provider];

  // Kobo Plus covers both Kobo stores: ask it once, under the first tracked one.
  const askedFor = new Set<MembershipKey>();
  const rows: ReactNode[] = [];
  for (const r of retailers) {
    rows.push(
      <RetailerRow key={r} retailer={r} provider={provider} saved={saved} eff={eff} anonymousChirp={anonymousChirp} />,
    );
    const key = RETAILER_MEMBERSHIP[r];
    if (key && !askedFor.has(key) && eff.tracked.includes(r) && sellsIn(r, eff.region)) {
      askedFor.add(key);
      rows.push(<MembershipRow key={key} membership={key} saved={saved} eff={eff} />);
    }
  }

  const trackedHere = retailers.filter((r) => eff.tracked.includes(r));
  const notes: ReactNode[] = [];
  if (available && state === "expired") {
    notes.push(
      <p key="expired" className={cx(st.tip, st.warnTip)}>
        <TriangleAlert className={st.tipIcon} aria-hidden="true" />
        <span>
          We skip {retailerList(trackedHere.length ? trackedHere : retailers)} in checks until you reconnect. Nothing else changes.
        </span>
      </p>,
    );
  }
  if (provider === "amazon" && available) {
    const audible = eff.tracked.includes("audible");
    const kindle = eff.tracked.includes("kindle");
    if (audible && kindle) {
      notes.push(
        <p key="tip" className={st.tip}>
          <span className={st.tipTag}>Tip</span>
          <span>
            <b>Keep both on.</b> Owning the Kindle ebook can make the Audible audiobook much cheaper (Whispersync), and
            we'll price that in.
          </span>
        </p>,
      );
    } else if (audible) {
      notes.push(
        <p key="tip" className={st.tip}>
          <span className={st.tipTag}>Tip</span>
          <span>
            <b>Add Kindle too.</b> Owning the ebook can make the audiobook much cheaper.
          </span>
        </p>,
      );
    }
  }
  if (provider === "chirp" && available) {
    notes.push(
      <p key="wishlist" className={st.tip}>
        <Info className={st.tipIcon} aria-hidden="true" />
        <span>{state === "connected" ? CHIRP_WISHLIST_NOTE : CHIRP_WISHLIST_SIGN_IN}</span>
      </p>,
    );
  }

  return (
    <div className={s.fw}>
      <section
        className={cx(st.stc, available && state === "expired" && st.alert, !available && st.na)}
        aria-labelledby={titleId}
      >
        <div className={st.sh}>
          <div className={st.nm}>
            <h3 className={st.nmTitle}>
              <span id={titleId}>{PROVIDER_LABEL[provider]}</span>
              <StatusPill state={pill[0]}>{pill[1]}</StatusPill>
            </h3>
            <span className={st.nmSub}>{sub}</span>
          </div>
          {action}
        </div>
        {rows}
        {notes.length > 0 && <div className={st.notes}>{notes}</div>}
      </section>
    </div>
  );
}

const FORMAT_SHORT = { audiobook: "Audiobooks", ebook: "Ebooks" } as const;

function RetailerRow({ retailer, provider, saved, eff, anonymousChirp }: {
  retailer: RetailerCode;
  provider: ProviderCode;
  saved: Settings;
  eff: Effective;
  anonymousChirp: boolean;
}) {
  const id = useId();
  const available = sellsIn(retailer, eff.region);
  const on = available && eff.tracked.includes(retailer);
  const changed = available && on !== saved.trackedRetailers.includes(retailer);
  const single = PROVIDER_RETAILERS[provider].length === 1;
  const label = single ? `Track ${RETAILER_LABEL[retailer]}` : RETAILER_LABEL[retailer];
  let sub: string;
  if (!available) sub = "Not in your region";
  else if (!on && changed) sub = "Off · saving deletes its price history";
  else if (!on) sub = "Off · not checked";
  else if (anonymousChirp) sub = "We can’t see what you already own on Chirp.";
  else sub = single ? "Wishlist & library" : `${FORMAT_SHORT[RETAILER_FORMAT[retailer]]} · wishlist & library`;
  return (
    <div className={cx(st.srow, !available && st.disabled)}>
      <Switch id={id} label={label} hideLabel checked={on} disabled={!available} onCheckedChange={(v) => setTracked(eff, retailer, v)} />
      <div className={st.sn}>
        <label htmlFor={id}>{label}</label>
        <span>{sub}</span>
      </div>
      {changed && <UnsavedTag />}
    </div>
  );
}

/** What a "Yes" changes, said under every answered question. */
const MEMBERSHIP_EFFECT: Record<MembershipKey, string> = {
  audiblePlus: "Yes: books in Audible Plus won't show as deals.",
  kindleUnlimited: "Yes: books in Kindle Unlimited won't show as deals.",
  koboPlus: "Yes: books in Kobo Plus won't show as deals.",
};

function MembershipRow({ membership, saved, eff }: { membership: MembershipKey; saved: Settings; eff: Effective }) {
  const labelId = useId();
  const value = eff.memberships[membership];
  const changed = value !== saved.memberships[membership];
  const open = value === null;
  const keys = radioGroupKeys([true, false] as const, value, (v) => setMembership(membership, v));
  return (
    <div className={cx(st.srow, st.mem, open && st.memOpen)}>
      <div className={st.sn}>
        <b id={labelId}>{MEMBERSHIP_LABEL[membership]}</b>
        <span>
          {open ? "Answer this so we don't show deals you already get free." : MEMBERSHIP_EFFECT[membership]}
        </span>
      </div>
      {changed && !open && <UnsavedTag />}
      <span className={st.yn} role="radiogroup" aria-labelledby={labelId} onKeyDown={keys.onKeyDown}>
        {([true, false] as const).map((v, i) => (
          <button
            key={String(v)}
            type="button"
            role="radio"
            aria-checked={value === v}
            tabIndex={keys.tabIndex(i)}
            onClick={() => setMembership(membership, v)}
          >
            {v ? "Yes" : "No"}
          </button>
        ))}
      </span>
    </div>
  );
}

function HowItWorksSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="How sign-ins work"
      footer={
        <div className={s.sheetActions}>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            Got it
          </Button>
        </div>
      }
    >
      <div className={st.howBody}>
        <p>
          <b>Your sign-ins are stored on this device.</b> Connecting a store signs you in once. What the store hands
          back is kept in this browser, on this device only.
        </p>
        <p>
          When we check prices or your library, the request goes through our relay to the store, because stores don't
          answer web pages directly. The relay passes it on and keeps nothing: it's never stored or logged.
        </p>
        <p>
          Libro.fm and Chirp passwords are sent once, to sign you in, and never kept. Amazon and Kobo sign-ins happen
          on their own pages, so we never see those passwords at all.
        </p>
        <p>
          Disconnecting forgets the sign-in on this device. For Amazon, we also remove the device we added to your account
          if Amazon lets us.
        </p>
      </div>
    </Sheet>
  );
}

const DISCONNECT_COPY: Record<ProviderCode, string> = {
  amazon:
    "We'll forget your Amazon sign-in on this device. We'll also remove Dog-Ear Deals from your Amazon devices if Amazon lets us (it's listed as “Audible for iPhone”); if it's still there later, you can remove it in Amazon's device settings. Audible and Kindle stay turned on, but we can't check them until you connect again.",
  kobo: "We'll forget your Kobo sign-in on this device. Kobo eBooks and Kobo audiobooks stay turned on, but we can't check them until you connect again.",
  librofm: "We'll forget your Libro.fm sign-in on this device. Libro.fm stays turned on, but we can't check it until you connect again.",
  chirp:
    "We'll forget your Chirp sign-in on this device. Chirp prices still work without it, but we can't see what you already own there.",
};

function DisconnectSheet({ provider, onClose }: { provider: ProviderCode | null; onClose: () => void }) {
  const engine = useEngine();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const label = provider ? PROVIDER_LABEL[provider] : "";
  const confirm = () => {
    if (!provider || busy) return;
    setBusy(true);
    engine
      .disconnect(provider)
      .then(
        () => {
          toast.show({ message: `${label} disconnected` });
          onClose();
        },
        () => toast.show({ message: `We couldn't disconnect ${label}. Try again.`, tone: "warn" }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Sheet
      open={provider !== null}
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
      title={`Disconnect ${label}?`}
      footer={
        <div className={s.sheetActions}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={confirm} disabled={busy}>
            {busy ? "Disconnecting…" : `Disconnect ${label}`}
          </Button>
        </div>
      }
    >
      {provider && (
        <div className={st.howBody}>
          <p>{DISCONNECT_COPY[provider]}</p>
        </div>
      )}
    </Sheet>
  );
}
