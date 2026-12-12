import { BookMarked, FileSpreadsheet, Heart } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { RETAILER_REGIONS } from "../../../core";
import type { RegionCode, RetailerCode } from "../../../engine/api";
import { CheckCard, Skeleton, cx, useIsDesktop, useToast } from "../../components";
import { READING_APP_KINDS, WISHLIST_SOURCES, importQueue, storeOf, unavailableReason, type SourcePick } from "./flow";
import { Frame, Hl, SectionLabel } from "./Frame";
import { useEngineQuery, useSetup } from "./hooks";
import { Cta } from "./parts";
import styles from "./Sources.module.css";

const APP_TEXT: Record<(typeof READING_APP_KINDS)[number], { title: string; desc: string }> = {
  storygraph: { title: "StoryGraph", desc: "Export from Manage Account" },
  goodreads: { title: "Goodreads", desc: "Export from My Books" },
  hardcover: { title: "Hardcover", desc: "Export from Settings → Account" },
  custom: { title: "Another spreadsheet", desc: "Any CSV with Title and Author columns" },
};
const WISHLIST_TEXT: Record<string, { title: string; desc: string; tile: string }> = {
  audible: { title: "Audible", desc: "Wishlist · Amazon sign-in", tile: "Wishlist" },
  librofm: { title: "Libro.fm", desc: "Wishlist · email sign-in", tile: "Wishlist" },
  chirp: { title: "Chirp", desc: "Wishlist · only books on sale now", tile: "On-sale books only" },
  kobo_ebook: { title: "Kobo", desc: "Wishlist · code sign-in", tile: "Wishlist" },
};

function wishlistBlocked(r: RetailerCode, region: RegionCode): string | null {
  return RETAILER_REGIONS[r].includes(region) ? null : unavailableReason(storeOf(r), region);
}

/** Step 2: where the want-to-read list lives. Several picks allowed; picking nothing skips ahead. */
export function SourcesStep() {
  const navigate = useNavigate();
  const toast = useToast();
  const desktop = useIsDesktop();
  const { save } = useSetup();
  const device = desktop ? "device" : "phone";
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const [picked, setPicked] = useState<SourcePick[] | null>(null);
  const [busy, setBusy] = useState(false);
  const s = settings.data;
  const region = s?.region ?? "us";
  const current = (picked ?? s?.onboarding.sourcesPicked ?? []).filter(
    (p) => READING_APP_KINDS.includes(p as never) || !wishlistBlocked(p as RetailerCode, region),
  );
  const toggle = (p: SourcePick, on: boolean) =>
    setPicked(on ? [...current.filter((x) => x !== p), p] : current.filter((x) => x !== p));

  const go = async () => {
    if (!s || busy) return;
    setBusy(true);
    const queue = importQueue(current);
    try {
      await save({ step: queue.length ? "import" : "stores", sourcesPicked: current });
      navigate(queue.length ? `/setup/import/${queue[0]}` : "/setup/stores");
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };

  const n = current.length;
  return (
    <Frame
      step={2}
      back="/setup"
      title={
        <>
          Where do you keep your <Hl>want-to-read</Hl> list?
        </>
      }
      lede={desktop ? "Pick all that apply. Imports come next; store sign-ins after that." : "Pick all that apply."}
      actions={
        <Cta arrow={n > 0} onClick={() => void go()} disabled={!s || busy}>
          {n > 0 ? `Continue · ${n} selected` : "Skip for now"}
        </Cta>
      }
      note={`Everything stays on this ${device}. No account.`}
    >
      {!s ? (
        <Skeleton variant="block" count={4} height={58} label="Loading" />
      ) : (
        <div className={styles.cols}>
          <section aria-labelledby="src-apps">
            <SectionLabel id="src-apps" aside="Import a file">
              Reading apps
            </SectionLabel>
            <div className={styles.list}>
              {READING_APP_KINDS.map((k) => (
                <CheckCard
                  key={k}
                  checked={current.includes(k)}
                  onCheckedChange={(on) => toggle(k, on)}
                  title={APP_TEXT[k].title}
                  description={APP_TEXT[k].desc}
                  icon={k === "custom" ? <FileSpreadsheet /> : <BookMarked />}
                />
              ))}
            </div>
          </section>
          <section aria-labelledby="src-wishlists">
            <SectionLabel id="src-wishlists" aside="Sign in later">
              Store wishlists
            </SectionLabel>
            <div className={cx(styles.list, !desktop && styles.grid)}>
              {WISHLIST_SOURCES.map((r) => {
                const blocked = wishlistBlocked(r, region);
                const t = WISHLIST_TEXT[r];
                return (
                  <CheckCard
                    key={r}
                    layout={desktop || blocked ? "row" : "tile"}
                    checked={!blocked && current.includes(r)}
                    disabled={!!blocked}
                    onCheckedChange={(on) => toggle(r, on)}
                    title={t.title}
                    description={blocked ?? (desktop ? t.desc : t.tile)}
                    icon={<Heart />}
                    className={cx(blocked && styles.blocked)}
                  />
                );
              })}
            </div>
          </section>
        </div>
      )}
    </Frame>
  );
}
