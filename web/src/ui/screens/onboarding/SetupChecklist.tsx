import { Check, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ConnectionView, EngineApi, ExportView, RunGate, Settings } from "../../../engine/api";
import { Button, cx, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import styles from "./Checklist.module.css";
import { PROVIDER_LABEL, STORE_LABEL, importQueue, storesOf, trackedProviders } from "./flow";
import { currencySymbol, listJoin, regionCurrency, regionName } from "./format";
import { FLAG, readFlag, useEngineQuery, writeFlag } from "./hooks";

interface Data {
  settings: Settings;
  exports: ExportView[];
  tbr: number;
  connections: ConnectionView[];
  gate: RunGate;
}
async function load(e: EngineApi): Promise<Data> {
  const [settings, exports, totals, connections, gate] = await Promise.all([
    e.getSettings(),
    e.listExports(),
    e.tbrTotals(),
    e.listConnections(),
    e.getRunGate(),
  ]);
  return { settings, exports, tbr: totals.tbr, connections, gate };
}

interface Row {
  key: string;
  title: string;
  sub: string;
  done: boolean;
  to: string;
  hot?: boolean;
}

function rows(d: Data): Row[] {
  const { settings: s } = d;
  const started = s.onboarding.status !== "not_started";
  const stores = storesOf(s.trackedRetailers);
  const providers = trackedProviders(s.trackedRetailers);
  const byProvider = new Map(d.connections.map((c) => [c.provider, c]));
  const needSignIn = providers.filter((p) => p !== "chirp");
  const unconnected = needSignIn.filter((p) => byProvider.get(p)?.state !== "connected");
  const amazonPending = byProvider.get("amazon")?.pending?.kind === "amazon";
  const koboPending = byProvider.get("kobo")?.pending?.kind === "kobo";
  const firstExport = d.exports[0];
  const wantsImport = importQueue(s.onboarding.sourcesPicked).length > 0;

  let tbrSub: string;
  if (d.exports.length === 1 && firstExport) tbrSub = `${firstExport.onTbr.toLocaleString("en")} books from ${firstExport.displayName}`;
  else if (d.exports.length > 1) tbrSub = `${d.tbr.toLocaleString("en")} books from ${d.exports.length} lists`;
  else if (d.tbr > 0) tbrSub = `${d.tbr.toLocaleString("en")} books from your wishlists`;
  else tbrSub = "Add a StoryGraph, Goodreads or Hardcover export";

  let connectSub: string;
  if (amazonPending) connectSub = "Finish connecting Amazon: tap Continue";
  else if (koboPending) connectSub = "Enter your Kobo code to finish";
  else if (unconnected.length) connectSub = `${listJoin(unconnected.map((p) => PROVIDER_LABEL[p]))} not connected yet`;
  else if (needSignIn.length) connectSub = "All connected";
  else connectSub = "Nothing to connect";

  return [
    {
      key: "region",
      title: "Where you shop",
      sub: `${regionName(s.region)} · prices in ${currencySymbol(regionCurrency(s.region), s.region)}`,
      done: started,
      to: "/setup",
    },
    {
      key: "tbr",
      title: "Your TBR",
      sub: tbrSub,
      done: d.exports.length > 0 || d.tbr > 0 || (started && !wantsImport && s.onboarding.step !== "welcome" && s.onboarding.step !== "sources"),
      to: wantsImport ? "/setup/import" : "/setup/sources",
    },
    {
      key: "stores",
      title: "Stores to check",
      sub: stores.length ? listJoin(stores.map((x) => STORE_LABEL[x])) : "Pick the stores you buy from",
      done: stores.length > 0,
      to: "/setup/stores",
    },
    {
      key: "connect",
      title: "Connect your stores",
      sub: connectSub,
      done: stores.length > 0 && unconnected.length === 0 && !amazonPending && !koboPending,
      to: amazonPending ? "/setup/connect?connect=amazon" : koboPending ? "/setup/connect?connect=kobo" : "/setup/connect",
      hot: amazonPending || koboPending,
    },
    {
      key: "check",
      title: "Run your first check",
      sub: "About 3 minutes",
      done: d.gate.lastSucceededAt !== null,
      to: "/setup/ready",
    },
  ];
}

/**
 * "Finish setting up · 3 of 5 done", for the top of Deals while setup is unfinished. Renders nothing once setup is
 * finished, after the first successful check, or when hidden.
 */
export function SetupChecklistCard({ className }: { className?: string }) {
  const engine = useEngine();
  const navigate = useNavigate();
  const toast = useToast();
  const data = useEngineQuery(load, ["settings", "exports", "tbr", "connections", "runs"]);
  const [hidden, setHidden] = useState(() => readFlag(FLAG.checklistHidden) === "1");
  const [starting, setStarting] = useState(false);

  const d = data.data;
  if (!d || hidden) return null;
  if (d.settings.onboarding.status === "finished" || d.gate.lastSucceededAt !== null) return null;

  const list = rows(d);
  const done = list.filter((r) => r.done).length;
  const next = list.find((r) => !r.done);
  const canCheck = d.gate.state === "ready";

  const hide = () => {
    writeFlag(FLAG.checklistHidden, "1");
    setHidden(true);
    toast.show({
      message: "Setup checklist hidden",
      action: {
        label: "Undo",
        onAction: () => {
          writeFlag(FLAG.checklistHidden, null);
          setHidden(false);
        },
      },
    });
  };
  const checkAnyway = async () => {
    setStarting(true);
    try {
      await engine.updateSettings({ onboarding: { status: "in_progress", step: "first_check" } });
      navigate("/setup/check", { state: { start: true } });
    } catch {
      setStarting(false);
    }
  };
  const continueSetup = () => navigate(next?.to ?? "/setup/ready");

  return (
    <section className={cx(styles.wrap, className)} aria-labelledby="setup-checklist-h">
      <div className={styles.checklist}>
        <div className={styles.clh}>
          <div>
            <h2 id="setup-checklist-h">Finish setting up</h2>
            <span className="tnum">
              {done} of {list.length} done
            </span>
          </div>
          <button type="button" className={styles.hide} onClick={hide}>
            Hide
          </button>
        </div>
        <div className={styles.meter} role="progressbar" aria-valuemin={0} aria-valuemax={list.length} aria-valuenow={done} aria-label="Setup progress">
          {list.map((r) => (
            <i key={r.key} className={cx(r.done && styles.meterOn)} />
          ))}
        </div>
        <ul className={styles.rows}>
          {list.map((r) => (
            <li key={r.key}>
              <Link to={r.to} className={cx(styles.clr, r.done && styles.clrDone, r === next && styles.clrNext, r.hot && styles.clrHot)}>
                <span className={cx(styles.cb, r.done && styles.cbOn)} aria-hidden="true">
                  {r.done && <Check />}
                </span>
                <span className={styles.clt}>
                  <b>
                    {r.title}
                    {r.done && <span className="visually-hidden"> (done)</span>}
                  </b>
                  <span>{r.sub}</span>
                </span>
                <ChevronRight className={styles.chev} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
        <div className={styles.clAct}>
          <Button variant="primary" onClick={continueSetup}>
            Continue setup
          </Button>
          {canCheck && (
            <Button variant="ghost" size="sm" onClick={() => void checkAnyway()} disabled={starting}>
              Check anyway
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
