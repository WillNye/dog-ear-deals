import { CircleDollarSign, History, PlugZap, StoreIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { REGION_LABEL, RETAILER_LABEL, RETAILERS } from "../../../core";
import type { Memberships, RetailerCode, Settings, StructuralChangePreview, StructuralSettingsPatch } from "../../../engine/api";
import { Button, Sheet, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { clearDraft, describeChanges, effective, markUnsaved, normalize, openQuestions, turnedOff, useDraft } from "./draft";
import { JobNotice, useActiveJob, type ActiveJob } from "./JobGuard";
import { formatMoney } from "../onboarding/format";
import s from "./Settings.module.css";
import { retailerList } from "./storeInfo";

interface Pending {
  structural: StructuralSettingsPatch;
  memberships: Partial<Memberships> | undefined;
  preview: StructuralChangePreview;
  /** Stores that stop being checked (turned off, or not sold in the new region): their price history is deleted. */
  removed: RetailerCode[];
}

export interface SaveFlow {
  dirty: boolean;
  changes: string[];
  /** Membership questions still to answer before Save works. */
  questions: number;
  saving: boolean;
  /** A running check blocks a region change (it would mix two regions' prices). */
  job: ActiveJob;
  blocked: boolean;
  save: () => void;
  discard: () => void;
  /** The confirmation sheet (region change consequences). Render it once. */
  sheet: ReactNode;
}

/** What a region change does to Amazon. Removing the device is best effort (api.ts: disconnect). */
export const AMAZON_REGION_COPY =
  "Amazon accounts belong to one country's store, so saving signs you out of Amazon. We'll also remove Dog-Ear Deals from your Amazon devices if Amazon lets us.";

/** A region change keeps every price already collected for the stores that stay. */
export const KEEP_PRICES_COPY = "Prices you've already collected stay in each book's history.";

/** "Kobo eBooks' price history will be deleted." The engine has no per-store price count to add. */
export function priceHistoryLine(r: RetailerCode): string {
  const name = RETAILER_LABEL[r];
  return `${name}${name.endsWith("s") ? "’" : "’s"} price history will be deleted.`;
}

function questionText(n: number) {
  return n === 1 ? "Answer 1 question to save" : `Answer ${n} questions to save`;
}

/** Save and Discard for the Stores and Region drafts, with the "before you save" sheet for a region change. */
export function useSaveFlow(saved: Settings | undefined): SaveFlow {
  const engine = useEngine();
  const toast = useToast();
  const navigate = useNavigate();
  const draft = useDraft();
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const job = useActiveJob();
  const busy = useRef(false);

  const changes = saved ? describeChanges(saved, draft) : [];
  const dirty = changes.length > 0;
  const questions = saved && dirty ? openQuestions(saved, draft).length : 0;
  const blocked = !!job.reason && !!saved && !!normalize(saved, draft).region;

  // A reload or closing the tab warns while this is true (draft.ts), even after leaving Settings.
  useEffect(() => {
    markUnsaved(dirty);
  }, [dirty]);

  const commit = async (structural: StructuralSettingsPatch, memberships: Partial<Memberships> | undefined, amazonReconnect: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    let membershipsSaved = false;
    try {
      if (memberships) {
        await engine.updateSettings({ memberships });
        membershipsSaved = true;
      }
      if (structural.region || structural.trackedRetailers) await engine.saveStructuralSettings(structural);
      clearDraft();
      setPending(null);
      if (amazonReconnect) {
        toast.show({
          message: "Saved. Reconnect Amazon to check Audible and Kindle again.",
          action: { label: "Reconnect", onAction: () => navigate("/settings/stores") },
          duration: 8000,
        });
      } else {
        toast.show({ message: "Changes saved" });
      }
    } catch {
      toast.show({
        message:
          membershipsSaved && (structural.region || structural.trackedRetailers)
            ? "Your membership answers were saved, but not the rest. Your changes are still here; try again."
            : "We couldn't save your changes. They're still here; try again.",
        tone: "warn",
      });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const save = () => {
    if (!saved || saving || busy.current || questions > 0 || blocked) return;
    const n = normalize(saved, draft);
    const e = effective(saved, draft);
    const structural: StructuralSettingsPatch = {};
    if (n.region) structural.region = n.region;
    if (n.tracked) {
      // Keep the saved order (wishlist precedence) and add newly tracked stores at the end.
      const kept = saved.trackedRetailers.filter((r) => e.tracked.includes(r));
      structural.trackedRetailers = [...kept, ...e.tracked.filter((r) => !kept.includes(r))];
    }
    if (!structural.region && !structural.trackedRetailers) {
      void commit(structural, n.memberships, false);
      return;
    }
    const off = turnedOff(saved, draft);
    setSaving(true);
    engine
      .previewStructuralChange(structural)
      .then((preview) => {
        setSaving(false);
        const currencyChanges = preview.criteria.maxPrice.currency !== saved.criteria.maxPrice.currency;
        const removed = RETAILERS.filter((r) => off.includes(r) || preview.untracked.includes(r));
        if (preview.amazonReconnect || removed.length > 0 || currencyChanges) {
          setPending({ structural, memberships: n.memberships, preview, removed });
        } else {
          void commit(structural, n.memberships, false);
        }
      })
      .catch(() => {
        setSaving(false);
        toast.show({ message: "We couldn't check what this change does. Try again.", tone: "warn" });
      });
  };

  const discard = () => {
    clearDraft();
    toast.show({ message: "Changes discarded" });
  };

  const region = pending?.structural.region ?? saved?.region ?? "us";
  const sheetBlocked = !!job.reason && !!pending?.structural.region;
  const sheet = (
    <Sheet
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && !saving) setPending(null);
      }}
      title="Before you save"
      description={
        pending?.structural.region
          ? `Switching to ${REGION_LABEL[pending.structural.region]} changes a few things.`
          : "Turning a store off deletes what we've collected for it."
      }
      footer={
        <div className={s.sheetActions}>
          <Button variant="ghost" onClick={() => setPending(null)} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={saving || sheetBlocked}
            onClick={() => pending && void commit(pending.structural, pending.memberships, pending.preview.amazonReconnect)}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      }
    >
      {pending && saved && (
        <>
          <ul className={s.consequences}>
            {pending.preview.amazonReconnect && (
              <li className={s.consequence}>
                <PlugZap aria-hidden="true" />
                <div>
                  <b>You'll need to reconnect Amazon</b>
                  <span>{AMAZON_REGION_COPY} Connect it again from Stores &amp; connections after you save.</span>
                </div>
              </li>
            )}
            {pending.preview.untracked.length > 0 && (
              <li className={s.consequence}>
                <StoreIcon aria-hidden="true" />
                <div>
                  <b>We'll stop checking {retailerList(pending.preview.untracked)}</b>
                  <span>
                    {pending.preview.untracked.length === 1 ? "It doesn't" : "They don't"} sell in {REGION_LABEL[region]}, so{" "}
                    {pending.preview.untracked.length === 1 ? "it's" : "they're"} turned off when you save.
                  </span>
                </div>
              </li>
            )}
            {pending.removed.length > 0 && (
              <li className={s.consequence}>
                <History aria-hidden="true" />
                <div>
                  {pending.removed.map((r) => (
                    <b key={r}>{priceHistoryLine(r)}</b>
                  ))}
                  <span>
                    We delete the prices collected for a store when it stops being checked. If you turn it back on, its
                    history starts again from the next check.
                  </span>
                </div>
              </li>
            )}
            {pending.preview.criteria.maxPrice.currency !== saved.criteria.maxPrice.currency && (
              <li className={s.consequence}>
                <CircleDollarSign aria-hidden="true" />
                <div>
                  <b>Your price limit becomes {formatMoney(pending.preview.criteria.maxPrice, region)}</b>
                  <span>
                    Deal criteria follow your region's currency. It was {formatMoney(saved.criteria.maxPrice, saved.region)}.
                  </span>
                </div>
              </li>
            )}
          </ul>
          {pending.structural.region && <p className={s.sheetFoot}>{KEEP_PRICES_COPY}</p>}
          {sheetBlocked && <JobNotice active={job} />}
        </>
      )}
    </Sheet>
  );

  return { dirty, changes, questions, saving, job, blocked, save, discard, sheet };
}

/** Phone: the ink bar floating above the tab bar. */
export function SaveBar({ flow }: { flow: SaveFlow }) {
  const n = flow.changes.length;
  return (
    <div className={s.sbw} role="region" aria-label="Unsaved changes">
      <div className={s.savebar}>
        <span className={s.sbt} aria-live="polite">
          <b>{n === 1 ? "1 unsaved change" : `${n} unsaved changes`}</b>
          {flow.blocked ? flow.job.reason : flow.questions > 0 && questionText(flow.questions)}
        </span>
        <Button variant="ghost" size="sm" className={s.ghostOnInk} onClick={flow.discard} disabled={flow.saving}>
          Discard
        </Button>
        {flow.blocked ? (
          <Button variant="primary" size="sm" onClick={flow.job.stop} disabled={flow.job.stopping}>
            {flow.job.stopping ? "Stopping…" : "Stop"}
          </Button>
        ) : (
          <Button variant="primary" size="sm" onClick={flow.save} disabled={flow.saving || flow.questions > 0}>
            {flow.saving ? "Saving…" : "Save"}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Desktop: the sidebar panel listing each change. */
export function SavePanel({ flow }: { flow: SaveFlow }) {
  const n = flow.changes.length;
  return (
    <div className={s.fw}>
      <div className={s.ssave} role="region" aria-label="Unsaved changes">
        <b className={s.ssaveTitle} aria-live="polite">
          <span className={s.sdot} aria-hidden="true" />
          {n === 1 ? "1 unsaved change" : `${n} unsaved changes`}
        </b>
        <ul>
          {flow.changes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        {flow.questions > 0 && <p className={s.blocked}>{questionText(flow.questions)}</p>}
        {flow.blocked && <JobNotice active={flow.job} />}
        <div className={s.ssaveActions}>
          <Button variant="primary" size="sm" onClick={flow.save} disabled={flow.saving || flow.questions > 0 || flow.blocked}>
            {flow.saving ? "Saving…" : "Save changes"}
          </Button>
          <Button variant="ghost" size="sm" onClick={flow.discard} disabled={flow.saving}>
            Discard
          </Button>
        </div>
      </div>
    </div>
  );
}
