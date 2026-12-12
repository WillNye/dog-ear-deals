import { Inbox, Store } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { PROVIDER_LABEL, RETAILER_LABEL } from "../../../core";
import type { ProviderCode, RunGate } from "../../../engine/api";
import { Button, Skeleton } from "../../components";
import { listJoin } from "./format";
import { Frame, Hl } from "./Frame";
import { useEngineQuery, useSetup } from "./hooks";
import { Cta } from "./parts";
import styles from "./Ready.module.css";

const unique = <T,>(xs: T[]) => [...new Set(xs)];

/**
 * The gate says there is nothing to check. Say what is actually missing, from the engine's own readiness: the list,
 * a store, or a sign-in. One primary action goes straight to the fix.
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
      <Frame step={step} back={back} title={<>Nothing to check <Hl>yet</Hl>.</>}>
        <Skeleton variant="block" height={120} label="Loading" />
      </Frame>
    );
  }

  if (tbr === 0 && tracked.length === 0) {
    return (
      <Frame
        step={step}
        back={back}
        title={<>Nothing to check <Hl>yet</Hl>.</>}
        lede="Add your list or a store to start."
        actions={<Cta arrow onClick={() => navigate("/setup/sources")}>Add your list</Cta>}
        secondary={toApp}
      >
        <Art icon="list" />
      </Frame>
    );
  }

  const listLine = tbr > 0 ? `Your list is ready, with ${tbr.toLocaleString("en")} ${tbr === 1 ? "book" : "books"}. ` : "";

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

  const one: ProviderCode | null = needSignIn.length === 1 ? needSignIn[0] : null;
  const names = listJoin(needSignIn.map((p) => PROVIDER_LABEL[p]));
  return (
    <Frame
      step={step}
      back={back}
      title={<>Connect a store to check <Hl>prices</Hl>.</>}
      lede={`${listLine}We can’t check prices at ${names || "your stores"} until you sign in.${noSignIn ? `${noSignIn} You can add it instead.` : ""}`}
      actions={
        <Cta arrow onClick={() => navigate(one ? `/setup/connect?connect=${one}` : "/setup/connect")}>
          {one ? `Connect ${PROVIDER_LABEL[one]}` : "Connect a store"}
        </Cta>
      }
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
