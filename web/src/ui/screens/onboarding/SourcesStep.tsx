import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import type { LibraryExportKind } from "../../../engine/api";
import { Skeleton, plural, useToast } from "../../components";
import { READING_APPS } from "../../components/readingApps";
import { AppMark } from "../lists/ListParts";
import { STEP_NUMBER, pickReadingApp } from "./flow";
import { Frame, Hl, SectionLabel } from "./Frame";
import { useDevice, useEngineQuery, useSetup } from "./hooks";
import { YourLists } from "./ImportStep";
import { Cta, LinkAction } from "./parts";
import styles from "./Sources.module.css";

/** What each app's row says under its name. */
const APP_DESC: Record<LibraryExportKind, string> = {
  storygraph: "Export from Manage Account",
  goodreads: "Export from My Books",
  hardcover: "Export from Settings → Account",
  custom: "Any CSV with Title and Author columns",
};

/**
 * Step 2: where the want-to-read list lives. Picking a reading app goes straight to its import guide; once a list is
 * in, the guide comes back here to add another (the lists added so far show above the apps) or carry on to stores.
 * Someone without a reading app skips ahead. A connected store's wishlist is always synced, so stores aren't offered.
 */
export function SourcesStep() {
  const navigate = useNavigate();
  const toast = useToast();
  const device = useDevice();
  const { save } = useSetup();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const exports = useEngineQuery((e) => e.listExports(), ["exports", "tbr"]);
  const [busy, setBusy] = useState(false);
  const s = settings.data;
  // If the lists can't be read, carry on as if there are none: the picker and the skip still work.
  const lists = exports.data ?? [];
  const has = lists.length > 0;
  const ready = !!s && (!!exports.data || !!exports.error);

  const run = async (work: () => Promise<unknown>, to: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
      navigate(to);
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };
  const pick = (kind: LibraryExportKind) =>
    void run(() => save({ step: "import", sourcesPicked: pickReadingApp(s?.onboarding.sourcesPicked ?? [], kind) }), `/setup/import/${kind}`);
  const toStores = () => void run(() => save({ step: "stores" }), "/setup/stores");

  return (
    <Frame
      step={STEP_NUMBER.sources}
      back="/setup"
      title={
        has ? (
          <>
            Add <Hl>another</Hl> list?
          </>
        ) : (
          <>
            Where do you keep your <Hl>want-to-read</Hl> list?
          </>
        )
      }
      lede={
        has
          ? "Pick the app it’s from, or carry on to choose your stores."
          : "Pick the app you track books in. We’ll show you how to export your list from it."
      }
      actions={
        !ready ? undefined : has ? (
          <Cta arrow onClick={toStores} disabled={busy}>
            Continue
          </Cta>
        ) : (
          <LinkAction onClick={toStores} disabled={busy}>
            I don’t use a reading app
          </LinkAction>
        )
      }
      note={`Everything stays on this ${device}. No account.`}
    >
      {!ready ? (
        <Skeleton variant="block" count={4} height={62} label="Loading" />
      ) : (
        <>
          {has && (
            <section aria-labelledby="src-added">
              <SectionLabel id="src-added" aside={plural(lists.length, "list")}>
                Added so far
              </SectionLabel>
              <YourLists lists={lists} className={styles.added} />
            </section>
          )}
          <section aria-labelledby="src-apps">
            <SectionLabel id="src-apps" aside="Import a file">
              Reading apps
            </SectionLabel>
            <ul className={styles.list}>
              {READING_APPS.map((a) => {
                const count = lists.filter((l) => l.kind === a.kind).length;
                return (
                  <li key={a.kind}>
                    <button type="button" className={styles.app} onClick={() => pick(a.kind)} disabled={busy}>
                      <AppMark kind={a.kind} />
                      <span className={styles.text}>
                        <b>{a.kind === "custom" ? "Another spreadsheet" : a.name}</b>
                        <span>{count > 0 ? `${plural(count, "list")} added · add another` : APP_DESC[a.kind]}</span>
                      </span>
                      <ChevronRight className={styles.chev} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}
    </Frame>
  );
}
