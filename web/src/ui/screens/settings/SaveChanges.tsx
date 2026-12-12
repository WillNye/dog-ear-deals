import { CircleDollarSign, PlugZap, StoreIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { REGION_LABEL } from "../../../core";
import type { Memberships, Settings, StructuralChangePreview, StructuralSettingsPatch } from "../../../engine/api";
import { Button, Sheet, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { clearDraft, describeChanges, effective, normalize, openQuestions, useDraft } from "./draft";
import { formatMoney } from "./format";
import s from "./Settings.module.css";
import { retailerList } from "./storeInfo";

interface Pending {
  structural: StructuralSettingsPatch;
  memberships: Partial<Memberships> | undefined;
  preview: StructuralChangePreview;
}

export interface SaveFlow {
  dirty: boolean;
  changes: string[];
  /** Membership questions still to answer before Save works. */
  questions: number;
  saving: boolean;
  save: () => void;
  discard: () => void;
  /** The confirmation sheet (region change consequences). Render it once. */
  sheet: ReactNode;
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

  const changes = saved ? describeChanges(saved, draft) : [];
  const dirty = changes.length > 0;
  const questions = saved && dirty ? openQuestions(saved, draft).length : 0;

  // Leaving the page (reload, closing the tab) with unsaved changes asks first. In-app navigation keeps the draft.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const commit = async (structural: StructuralSettingsPatch, memberships: Partial<Memberships> | undefined, amazonReconnect: boolean) => {
    setSaving(true);
    try {
      if (memberships) await engine.updateSettings({ memberships });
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
      toast.show({ message: "We couldn't save your changes. Nothing was lost; try again.", tone: "warn" });
    } finally {
      setSaving(false);
    }
  };

  const save = () => {
    if (!saved || saving || questions > 0) return;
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
    setSaving(true);
    engine
      .previewStructuralChange(structural)
      .then((preview) => {
        setSaving(false);
        const currencyChanges = preview.criteria.maxPrice.currency !== saved.criteria.maxPrice.currency;
        if (preview.amazonReconnect || preview.untracked.length > 0 || currencyChanges) {
          setPending({ structural, memberships: n.memberships, preview });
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
  const sheet = (
    <Sheet
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && !saving) setPending(null);
      }}
      title="Before you save"
      description={pending?.structural.region ? `Switching to ${REGION_LABEL[pending.structural.region]} changes a few things.` : undefined}
      footer={
        <div className={s.sheetActions}>
          <Button variant="ghost" onClick={() => setPending(null)} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={saving}
            onClick={() => pending && void commit(pending.structural, pending.memberships, pending.preview.amazonReconnect)}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      }
    >
      {pending && saved && (
        <ul className={s.consequences}>
          {pending.preview.amazonReconnect && (
            <li className={s.consequence}>
              <PlugZap aria-hidden="true" />
              <div>
                <b>You'll need to reconnect Amazon</b>
                <span>
                  Amazon accounts belong to one country's store, so changing region signs you out of Amazon. Connect it
                  again from Stores &amp; connections after you save.
                </span>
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
      )}
    </Sheet>
  );

  return { dirty, changes, questions, saving, save, discard, sheet };
}

/** Phone: the ink bar floating above the tab bar. */
export function SaveBar({ flow }: { flow: SaveFlow }) {
  const n = flow.changes.length;
  return (
    <div className={s.sbw} role="region" aria-label="Unsaved changes">
      <div className={s.savebar}>
        <span className={s.sbt} aria-live="polite">
          <b>{n === 1 ? "1 unsaved change" : `${n} unsaved changes`}</b>
          {flow.questions > 0 && questionText(flow.questions)}
        </span>
        <Button variant="ghost" size="sm" className={s.ghostOnInk} onClick={flow.discard} disabled={flow.saving}>
          Discard
        </Button>
        <Button variant="primary" size="sm" onClick={flow.save} disabled={flow.saving || flow.questions > 0}>
          {flow.saving ? "Saving…" : "Save"}
        </Button>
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
        <div className={s.ssaveActions}>
          <Button variant="primary" size="sm" onClick={flow.save} disabled={flow.saving || flow.questions > 0}>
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
