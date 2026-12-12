import { CircleAlert, Clock, Info } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { PROVIDER_LABEL, PROVIDER_RETAILERS } from "../../../core";
import type { ConnectionView, LibraryRetailerSummary, ProviderCode } from "../../../engine/api";
import { Button, Skeleton, Stamp, cx, useToast, formatCount } from "../../components";
import { AmazonSheet } from "./AmazonSheet";
import styles from "./Connect.module.css";
import { PROVIDER_SUB, trackedProviders } from "./flow";
import { Frame, Hl } from "./Frame";
import { FLAG, readFlag, useEngineQuery, useSetup, writeFlag } from "./hooks";
import { KoboSheet } from "./KoboSheet";
import { Cta, StoreTile, TrustStrip } from "./parts";
import { PasswordSheet } from "./PasswordSheet";

const PROVIDERS: readonly ProviderCode[] = ["amazon", "librofm", "chirp", "kobo"];
const isProvider = (x: string | null): x is ProviderCode => !!x && (PROVIDERS as readonly string[]).includes(x);

function readDeferred(): ProviderCode[] {
  try {
    const v = JSON.parse(readFlag(FLAG.deferredProviders) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is ProviderCode => typeof x === "string" && isProvider(x)) : [];
  } catch {
    return [];
  }
}

function ownedCount(p: ProviderCode, summary: LibraryRetailerSummary[] | undefined): number {
  if (!summary) return 0;
  const rs = PROVIDER_RETAILERS[p];
  return summary.filter((s) => rs.includes(s.retailer)).reduce((n, s) => n + s.count, 0);
}

/** Step 5: one card per store that needs a sign-in. Every connection can wait; cancelling never untracks. */
export function ConnectStep() {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const { save } = useSetup();
  const [params, setParams] = useSearchParams();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const connections = useEngineQuery((e) => e.listConnections(), ["connections"]);
  const library = useEngineQuery((e) => e.librarySummary(), ["library", "connections"]);
  const [deferred, setDeferred] = useState<ProviderCode[]>(readDeferred);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const sheet = params.get("connect");
  const openProvider = isProvider(sheet) ? sheet : null;
  const open = (p: ProviderCode) => navigate({ search: `?connect=${p}` }, { state: { sheet: true } });
  const close = () => {
    if ((location.state as { sheet?: boolean } | null)?.sheet) navigate(-1);
    else setParams({}, { replace: true });
  };

  // The share sheet's address is read once: after that, `share=1` leaves the URL so a reload doesn't read it again.
  const dropShareFlag = useCallback(
    () =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete("share");
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  // An Amazon sign-in under 15 minutes old reopens straight on "tap Continue", even after a reload.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !connections.data) return;
    resumed.current = true;
    const amazon = connections.data.find((c) => c.provider === "amazon");
    if (!sheet && amazon?.pending?.kind === "amazon") setParams({ connect: "amazon" }, { replace: true });
  }, [connections.data, sheet, setParams]);

  const setLater = (p: ProviderCode, later: boolean) => {
    const next = later ? [...new Set([...deferred, p])] : deferred.filter((x) => x !== p);
    setDeferred(next);
    writeFlag(FLAG.deferredProviders, JSON.stringify(next));
  };
  const connected = (p: ProviderCode) => {
    setLater(p, false);
    close();
    // The card's Connected stamp shows it; a toast would follow the user onto the next step.
    setAnnouncement(`${PROVIDER_LABEL[p]} connected`);
  };
  const later = (p: ProviderCode) => {
    if (p !== "chirp") setLater(p, true);
    close();
  };

  const s = settings.data;
  const providers = s ? trackedProviders(s.trackedRetailers) : [];
  const byProvider = new Map((connections.data ?? []).map((c) => [c.provider, c]));
  const anyConnected = providers.some((p) => byProvider.get(p)?.state === "connected");
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await save({ step: "ready" });
      navigate("/setup/ready");
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };

  const chirpWishlist = !!s?.onboarding.sourcesPicked.includes("chirp");
  return (
    <Frame
      step={5}
      back="/setup/stores"
      title={
        <>
          Connect your <Hl>stores</Hl>
        </>
      }
      lede="One sign-in per store, once. It lets us check prices and skip books you already own."
      pinned={
        <div className={styles.pinGap}>
          <TrustStrip />
        </div>
      }
      actions={
        <Cta arrow onClick={() => void go()} disabled={busy || !s}>
          {anyConnected ? "Continue" : "Continue without connecting"}
        </Cta>
      }
      note={null}
    >
      {!s || !connections.data ? (
        <Skeleton variant="block" count={3} height={68} label="Loading stores" />
      ) : providers.length === 0 ? (
        <p className={styles.none}>
          <Info aria-hidden="true" />
          You haven’t picked any stores yet. You can choose them in Settings whenever you like.
        </p>
      ) : (
        <ul className={styles.slist}>
          {providers.map((p) => (
            <ProviderCard
              key={p}
              provider={p}
              connection={byProvider.get(p)}
              deferred={deferred.includes(p)}
              owned={ownedCount(p, library.data)}
              chirpWishlist={chirpWishlist}
              onConnect={() => open(p)}
            />
          ))}
        </ul>
      )}

      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
      <AmazonSheet
        open={openProvider === "amazon"}
        onOpenChange={(o) => !o && close()}
        connection={byProvider.get("amazon")}
        onConnected={() => connected("amazon")}
        onLater={() => later("amazon")}
        fromShare={params.get("share") === "1"}
        onSharedRead={dropShareFlag}
        origin="setup"
      />
      <PasswordSheet
        provider="librofm"
        open={openProvider === "librofm"}
        onOpenChange={(o) => !o && close()}
        onConnected={() => connected("librofm")}
        onLater={() => later("librofm")}
      />
      <PasswordSheet
        provider="chirp"
        open={openProvider === "chirp"}
        onOpenChange={(o) => !o && close()}
        onConnected={() => connected("chirp")}
        onLater={() => later("chirp")}
        chirpWishlist={chirpWishlist}
      />
      <KoboSheet
        open={openProvider === "kobo"}
        onOpenChange={(o) => !o && close()}
        connection={byProvider.get("kobo")}
        onConnected={() => connected("kobo")}
        onLater={() => later("kobo")}
      />
    </Frame>
  );
}

function ProviderCard({
  provider, connection, deferred, owned, chirpWishlist, onConnect,
}: {
  provider: ProviderCode;
  connection: ConnectionView | undefined;
  deferred: boolean;
  owned: number;
  chirpWishlist: boolean;
  onConnect: () => void;
}) {
  const state = connection?.state ?? "disconnected";
  const pending = connection?.pending;
  const name = PROVIDER_LABEL[provider];
  const isConnected = state === "connected";
  const anonymous = provider === "chirp" && !isConnected && state !== "expired";
  const later = deferred && !isConnected && !pending;

  let side;
  if (isConnected) side = <Stamp kind="connected" />;
  else if (state === "expired")
    side = (
      <span className={cx(styles.stat, styles.statWarn)}>
        <CircleAlert aria-hidden="true" />
        Needs attention
      </span>
    );
  else if (pending)
    side = (
      <span className={cx(styles.stat, styles.statWarn)}>
        <Clock aria-hidden="true" />
        In progress
      </span>
    );
  else if (later)
    side = (
      <span className={cx(styles.stat, styles.statLater)}>
        <Clock aria-hidden="true" />
        Later
      </span>
    );
  else
    side = (
      <Button size="sm" variant="tint" onClick={onConnect} aria-label={`${anonymous ? "Sign in to" : "Connect"} ${name}`}>
        {anonymous ? "Sign in" : "Connect"}
      </Button>
    );

  return (
    <li className={cx(styles.cnWrap, isConnected && styles.cnWrapDone)}>
      <div className={cx(styles.cn, later && styles.cnLater, pending && styles.cnHot)}>
        <div className={styles.cnh}>
          <StoreTile kind={provider} />
          <span className={styles.nm}>
            <b>{name}</b>
            <span>{PROVIDER_SUB[provider]}</span>
          </span>
          {side}
        </div>
        {isConnected && (owned > 0 || connection?.label) && (
          <p className={styles.cnm}>
            {owned > 0 ? (
              <>
                <b className="tnum">{formatCount(owned)}</b> {owned === 1 ? "book" : "books"} you own{" "}
                {owned === 1 ? "is" : "are"} hidden from deals.
              </>
            ) : (
              <>Signed in as {connection?.label}</>
            )}
          </p>
        )}
        {state === "expired" && (
          <div className={styles.cnf}>
            <p>The sign-in expired, so {name} is skipped until you sign in again.</p>
            <Button size="sm" variant="tint" onClick={onConnect}>
              Reconnect
            </Button>
          </div>
        )}
        {pending && !isConnected && (
          <div className={styles.cnf}>
            <p className={styles.hot}>
              {pending.kind === "amazon" ? "Finish connecting Amazon: tap Continue" : "Waiting for your Kobo code"}
            </p>
            <Button size="sm" variant="primary" onClick={onConnect}>
              {pending.kind === "amazon" ? "Continue" : "Show code"}
            </Button>
          </div>
        )}
        {later && (
          <div className={styles.cnf}>
            <p>Skipped until you connect. It’s in your setup checklist.</p>
            <Button size="sm" variant="tint" onClick={onConnect}>
              Connect
            </Button>
          </div>
        )}
        {anonymous && (
          <p className={styles.cnm}>
            No sign-in needed: we still check Chirp prices. We can’t see what you already own on Chirp.
            {chirpWishlist && " Sign in to bring in your Chirp wishlist (only books on sale right now)."}
          </p>
        )}
        {provider === "chirp" && isConnected && chirpWishlist && (
          <p className={styles.cnm}>Chirp’s wishlist brings in only books on sale right now.</p>
        )}
      </div>
    </li>
  );
}
