import { Check } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { EXPORT_KIND_LABEL } from "../../../core";
import type { EngineApi, ExportView, OriginView, ProviderCode, RunGate, Settings, WishlistRow } from "../../../engine/api";
import { Button, Cover, Skeleton, cx, formatCount } from "../../components";
import { useEngine } from "../../engine/provider";
import { CriteriaSentence } from "./CriteriaSentence";
import { STEP_NUMBER, STORE_LABEL, STORE_RETAILERS, needsConnectStep, storesOf, type StoreId } from "./flow";
import { currencySymbol, regionCurrency, regionName } from "./format";
import { Frame, Hl } from "./Frame";
import { useDevice, useEngineQuery } from "./hooks";
import { NothingToCheck } from "./NothingToCheck";
import styles from "./Ready.module.css";
import { Cta } from "./parts";

interface SourceRow {
  key: string;
  label: string;
  count: number;
}
interface Summary {
  tbr: number;
  sources: SourceRow[];
  overlap: number;
  covers: WishlistRow[];
}

async function loadSummary(e: EngineApi): Promise<Summary> {
  const [exports, page] = await Promise.all([
    e.listExports(),
    e.wishlist({ sort: "added", dir: "desc", window: { offset: 0, limit: 4 } }),
  ]);
  const retailerOrigins = page.origins.filter((o: OriginView) => o.kind === "retailer");
  const retailerCounts = await Promise.all(
    retailerOrigins.map((o) => e.wishlist({ origin: o.origin, sort: "title", dir: "asc", window: { offset: 0, limit: 1 } }).then((p) => p.total)),
  );
  const sources: SourceRow[] = [
    ...exports.map((x: ExportView) => ({ key: `export:${x.id}`, label: x.displayName || EXPORT_KIND_LABEL[x.kind], count: x.onTbr })),
    ...retailerOrigins.map((o, i) => ({ key: o.origin, label: o.label, count: retailerCounts[i] })),
  ].filter((s) => s.count > 0);
  const sum = sources.reduce((n, s) => n + s.count, 0);
  return { tbr: page.totals.tbr, sources, overlap: Math.max(0, sum - page.totals.tbr), covers: page.items };
}

/** Step 5: "You're set." What we'll watch, where, and the deal criteria, with the first check one tap away. */
export function ReadyStep() {
  const engine = useEngine();
  const navigate = useNavigate();
  const device = useDevice();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const summary = useEngineQuery(loadSummary, ["exports", "wishlist", "tbr"]);
  const connections = useEngineQuery((e) => e.listConnections(), ["connections"]);
  const gate = useEngineQuery((e) => e.getRunGate(), ["settings", "connections", "runs", "tbr"]);

  const s = settings.data;
  const back = s ? (needsConnectStep(s) ? "/setup/connect" : "/setup/stores") : "/setup/stores";
  const nothing = gate.data?.state === "nothing_to_check";
  const run = () => navigate("/setup/check", { state: { start: true } });

  if (!s || !summary.data || !gate.data) {
    return (
      <Frame step={STEP_NUMBER.ready} back={back} title={<>You’re <Hl>set</Hl>.</>} lede="Here’s what we’ll watch. Tap to change.">
        <Skeleton variant="block" height={190} label="Loading your summary" />
        <Skeleton variant="block" count={2} height={80} />
      </Frame>
    );
  }

  if (nothing) return <NothingToCheck gate={gate.data} step={STEP_NUMBER.ready} back={back} />;

  const owned = (connections.data ?? []).some((c) => c.state === "connected");
  return (
    <Frame
      step={STEP_NUMBER.ready}
      back={back}
      title={
        <>
          You’re <Hl>set</Hl>.
        </>
      }
      lede="Here’s what we’ll watch. Tap to change."
      actions={
        <Cta arrow onClick={run}>
          Run my first check
        </Cta>
      }
      note={`Everything stays on this ${device}`}
    >
      <div className={styles.grid}>
        <SummaryCard summary={summary.data} />
        <div className={styles.side}>
          <StoresCard settings={s} gate={gate.data} onEdit={() => navigate("/setup/stores")} />
          <section className={cx(styles.minic, styles.crit)} aria-labelledby="crit-h">
            <div className={styles.mh}>
              <h2 id="crit-h">Deals worth showing</h2>
              <span>{owned ? "Skipping books you own" : "Change these any time"}</span>
            </div>
            <CriteriaSentence
              criteria={s.criteria}
              region={s.region}
              onSave={(criteria) => engine.updateSettings({ criteria })}
            />
          </section>
        </div>
      </div>
    </Frame>
  );
}

function SummaryCard({ summary }: { summary: Summary }) {
  const navigate = useNavigate();
  return (
    <div className={styles.sumWrap}>
      <section className={styles.sum} aria-labelledby="sum-h">
        <h2 id="sum-h" className="visually-hidden">
          Your list
        </h2>
        <div className={styles.sumTop}>
          {summary.covers.length > 0 && (
            <div className={styles.fan} aria-hidden="true">
              {summary.covers.map((b, i) => (
                <div key={`${b.title}-${b.format}`} className={styles.fanItem} style={{ transform: FAN[i] }}>
                  <Cover title={b.title} author={b.authors} imageUrl={b.imageUrl ?? undefined} width={48} />
                </div>
              ))}
            </div>
          )}
          <p className={styles.bign}>
            <b className="tnum">{formatCount(summary.tbr)}</b>
            <span>{summary.tbr === 1 ? "book to watch" : "books to watch"}</span>
          </p>
        </div>
        {summary.sources.length > 0 ? (
          <table className={styles.src}>
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">Books</th>
              </tr>
            </thead>
            <tbody>
              {summary.sources.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.label}</th>
                  <td className="tnum">{formatCount(r.count)}</td>
                </tr>
              ))}
              {summary.overlap > 0 && (
                <tr className={styles.dup}>
                  <th scope="row">On more than one list</th>
                  <td className="tnum">−{formatCount(summary.overlap)}</td>
                </tr>
              )}
            </tbody>
          </table>
        ) : (
          <div className={styles.nolist}>
            <p>No list yet. We’ll still check your stores’ wishlists.</p>
            <Button size="sm" variant="tint" onClick={() => navigate("/setup/sources")}>
              Add your list
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}

const FAN = ["rotate(-9deg) translate(4px, 6px)", "rotate(-3deg)", "rotate(3deg) translate(-2px, 2px)", "rotate(8deg) translate(-4px, 6px)"];

type Readiness = "ready" | "anonymous" | "needs_sign_in";

/** A store is ready when any of its tracked retailers is signed in, or prices without a sign-in. */
function storeReadiness(store: StoreId, gate: RunGate): { state: Readiness; provider: ProviderCode | null } {
  const rs = gate.retailers.filter((r) => r.tracked && STORE_RETAILERS[store].includes(r.retailer));
  const provider = rs[0]?.provider ?? null;
  if (rs.some((r) => r.status === "ready")) return { state: "ready", provider };
  if (rs.some((r) => r.status === "anonymous")) return { state: "anonymous", provider };
  return { state: "needs_sign_in", provider };
}

function StoresCard({ settings, gate, onEdit }: { settings: Settings; gate: RunGate; onEdit: () => void }) {
  const stores = storesOf(settings.trackedRetailers);
  const cur = regionCurrency(settings.region);
  return (
    <section className={styles.minic} aria-labelledby="stores-h">
      <div className={styles.mh}>
        <h2 id="stores-h">
          {stores.length} {stores.length === 1 ? "store" : "stores"}
        </h2>
        <span>
          Prices in {currencySymbol(cur, settings.region)} · {regionName(settings.region)}
        </span>
      </div>
      {stores.length ? (
        <ul className={styles.stc}>
          {stores.map((st) => {
            const { state, provider } = storeReadiness(st, gate);
            if (state === "needs_sign_in") {
              return (
                <li key={st} className={cx(styles.sc, styles.off)}>
                  {STORE_LABEL[st]}
                  <small>Not connected ·</small>
                  <Link
                    className={styles.scLink}
                    to={provider ? `/setup/connect?connect=${provider}` : "/setup/connect"}
                    aria-label={`Connect ${STORE_LABEL[st]}`}
                  >
                    Connect
                  </Link>
                </li>
              );
            }
            return (
              <li key={st} className={cx(styles.sc, state === "anonymous" && styles.soft)}>
                <Check aria-label="ready" />
                {STORE_LABEL[st]}
                {state === "anonymous" && <small>no sign-in</small>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.none}>
          No stores yet. We’ll still show your list.{" "}
          <button type="button" className={styles.edit} onClick={onEdit}>
            Choose stores
          </button>
        </p>
      )}
    </section>
  );
}
