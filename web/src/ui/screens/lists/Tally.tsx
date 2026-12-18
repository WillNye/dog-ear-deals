import type { EngineApi, OriginView, TbrTotals, WishlistQuery } from "../../../engine/api";
import { formatCount, Skeleton } from "../../components";
import { useEngineQuery } from "../runs/engineHooks";
import styles from "./Lists.module.css";

export interface OriginShare extends OriginView {
  /** Books on the TBR that came only from this origin. */
  only: number;
}

const one: Pick<WishlistQuery, "sort" | "dir" | "window"> = { sort: "title", dir: "asc", window: { offset: 0, limit: 1 } };

/** Per origin: its TBR books minus those also on another list, so the bar adds up to the TBR. */
export async function originShares(engine: EngineApi, origins: OriginView[]): Promise<OriginShare[]> {
  return Promise.all(
    origins.map(async (o) => {
      const [all, multi] = await Promise.all([
        engine.wishlist({ ...one, origin: o.origin }),
        engine.wishlist({ ...one, origin: o.origin, multiList: true }),
      ]);
      return { ...o, only: Math.max(0, all.total - multi.total) };
    }),
  );
}

/** Desktop TBR tally: total once each, where the books come from, and how many are on more than one list. */
export function Tally({ totals, origins }: { totals: TbrTotals; origins: OriginView[] }) {
  const key = origins.map((o) => o.origin).join("|");
  const shares = useEngineQuery((e) => originShares(e, origins), ["exports", "tbr", "wishlist"], key);
  const parts = shares.data ?? [];
  return (
    <section className={styles.tallyWrap} aria-labelledby="tally-total">
      <div className={styles.tally}>
        <div className={styles.tn}>
          <b id="tally-total">{formatCount(totals.tbr)}</b>
          <span>books on your TBR, each counted once</span>
        </div>
        <div>
          <div className={styles.th}>
            <span>Where they come from</span>
            <em>Only on one list · on 2+ lists</em>
          </div>
          {shares.data ? (
            <>
              <div className={styles.tbar} aria-hidden="true">
                {parts.map((p, i) =>
                  p.only > 0 ? <i key={p.origin} data-s={(i % 5) + 1} style={{ flexGrow: p.only }} /> : null,
                )}
                {totals.multiList > 0 && <i data-s="multi" style={{ flexGrow: totals.multiList }} />}
              </div>
              <ul className={styles.leg}>
                {parts.map((p, i) => (
                  <li key={p.origin}>
                    <i data-s={(i % 5) + 1} aria-hidden="true" />
                    {p.label} <b>{formatCount(p.only)}</b>
                  </li>
                ))}
                <li>
                  <i data-s="multi" aria-hidden="true" />
                  On 2+ lists <b>{formatCount(totals.multiList)}</b>
                </li>
              </ul>
            </>
          ) : (
            <Skeleton variant="line" count={2} label="Counting where your books come from" />
          )}
        </div>
        <div className={styles.ta}>
          <div className={styles.tn} data-acc>
            <b>{formatCount(totals.multiList)}</b>
            <span>on more than one list</span>
          </div>
        </div>
      </div>
    </section>
  );
}
