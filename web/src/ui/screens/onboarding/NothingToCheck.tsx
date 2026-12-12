import { Inbox, Store } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { PROVIDER_LABEL, RETAILER_LABEL } from "../../../core";
import type { ProviderCode, RunGate } from "../../../engine/api";
import { Button, ErrorCard, Skeleton, plural, listJoin } from "../../components";
import { Frame, Hl } from "./Frame";
import { useEngineQuery, useSetup } from "./hooks";
import { Cta } from "./parts";
import styles from "./Ready.module.css";

const unique = <T,>(xs: T[]) => [...new Set(xs)];

/**
 * The gate says there is nothing to check. Say what is actually missing, from the engine's own readiness: the list,
 * a store, or a sign-in. One primary action goes straight to the fix; with no list, that is adding it, whatever else
 * is missing.
 */
export function NothingToCheck({ gate, step, back }: { gate: RunGate; step?: number; back?: string }) {
  const navigate = useNavigate();
  const { later } = useSetup();
  const totals = useEngineQuery((e) => e.tbrTotals(), ["tbr", "exports", "wishlist"]);
  const tbr = totals.data?.tbr ?? 0;

  const tracked = gate.retailers.filter((r) => r.tracked && r.status !== "unavailable_in_region");
  const needSignIn = unique(tracked.filter((r) => r.status === "not_connected" || r.status === "expired").map((r) => r.provider));
  // Stores sold here that price without a sign-in (Chirp in the US and Canada), not yet tracked.
  const anonymous = unique(gate.retailers.filter((r) => !r.tracked && r.status === "anonymous").map((r) => RETAILER_LABEL[r.retailer]));
  const noSignIn = anonymous.length ? ` ${listJoin(anonymous)} ${anonymous.length === 1 ? "needs" : "need"} no sign-in.` : "";

  const toApp = (
    <Button variant="ghost" block onClick={() => void later()}>
      Go to the app
    </Button>
  );

  if (!totals.data) {
    return (
      <Frame step={step} back={back} title={<>Nothing to check <Hl>yet</Hl>.</>} secondary={totals.error ? toApp : undefined}>
        {totals.error && !totals.loading ? (
          <ErrorCard
            title="We couldn’t load your list"
            actions={
              <Button size="sm" variant="primary" onClick={totals.reload}>
                Try again
              </Button>
            }
          >
            <p>Nothing was lost. Try again, or go to the app and come back to setup later.</p>
          </ErrorCard>
        ) : (
          <Skeleton variant="block" height={120} label="Loading" />
        )}
      </Frame>
    );
  }

  const one: ProviderCode | null = needSignIn.length === 1 ? needSignIn[0] : null;
  const names = listJoin(needSignIn.map((p) => PROVIDER_LABEL[p]));
  const connect = () => navigate(one ? `/setup/connect?connect=${one}` : "/setup/connect");
  const connectLabel = one ? `Connect ${PROVIDER_LABEL[one]}` : "Connect a store";

  if (tbr === 0) {
    const lede =
      tracked.length === 0
        ? "Add your list or a store to start."
        : needSignIn.length
          ? `Add your list to start. You’ll also need to sign in to ${names} before we can check prices there.`
          : "Add your list to start.";
    return (
      <Frame
        step={step}
        back={back}
        title={<>Nothing to check <Hl>yet</Hl>.</>}
        lede={lede}
        actions={<Cta arrow onClick={() => navigate("/setup/sources")}>Add your list</Cta>}
        secondary={
          needSignIn.length ? (
            <div className={styles.secondaries}>
              <Button variant="ghost" block onClick={connect}>
                {connectLabel}
              </Button>
              {toApp}
            </div>
          ) : (
            toApp
          )
        }
      >
        <Art icon="list" />
      </Frame>
    );
  }

  const listLine = `Your list is ready, with ${plural(tbr, "book")}. `;

  if (tracked.length === 0) {
    return (
      <Frame
        step={step}
        back={back}
        title={<>Pick a store to <Hl>check</Hl>.</>}
        lede={`${listLine}Choose at least one store so we can check prices.${noSignIn}`}
        actions={<Cta arrow onClick={() => navigate("/setup/stores")}>Choose stores</Cta>}
        secondary={toApp}
      >
        <Art icon="store" />
      </Frame>
    );
  }

  return (
    <Frame
      step={step}
      back={back}
      title={<>Connect a store to check <Hl>prices</Hl>.</>}
      lede={`${listLine}We can’t check prices at ${names || "your stores"} until you sign in.${noSignIn ? `${noSignIn} You can add it instead.` : ""}`}
      actions={<Cta arrow onClick={connect}>{connectLabel}</Cta>}
      secondary={
        <div className={styles.secondaries}>
          <Button variant="ghost" block onClick={() => navigate("/setup/stores")}>
            Choose other stores
          </Button>
          {toApp}
        </div>
      }
    >
      <Art icon="store" />
    </Frame>
  );
}

function Art({ icon }: { icon: "list" | "store" }) {
  return <div className={styles.emptyArt} aria-hidden="true">{icon === "list" ? <Inbox /> : <Store />}</div>;
}
