import {
  REGION_CURRENCY, RETAILER_REGIONS, rebaseCriteria, validateCriteria,
  type RetailerCode, type Settings,
} from "../core";
import type { AmazonTokens } from "../schema/generated";
import type { EngineApi, StructuralChangePreview, StructuralSettingsPatch } from "./api";
import { ALL_TOPICS, EngineError, type ServiceEnv } from "./env";

export type SettingsApi = Pick<EngineApi, "getSettings" | "updateSettings" | "previewStructuralChange" | "saveStructuralSettings">;

interface StructuralPlan extends StructuralChangePreview { region: Settings["region"]; tracked: RetailerCode[] }

/** Drops explicit `undefined` values so they cannot overwrite stored ones. */
function defined<T extends object>(patch: T | undefined): Partial<T> {
  return Object.fromEntries(Object.entries(patch ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function createSettingsService(env: ServiceEnv, o: { deregisterAmazon(tokens: AmazonTokens): void }): SettingsApi {
  function plan(current: Settings, patch: StructuralSettingsPatch): StructuralPlan {
    const region = patch.region ?? current.region;
    const regionChanged = region !== current.region;
    const patched = patch.trackedRetailers ?? current.trackedRetailers;
    const tracked: RetailerCode[] = [];
    const untracked: RetailerCode[] = [];
    for (const r of patched) {
      if (tracked.includes(r) || untracked.includes(r)) continue;
      if (RETAILER_REGIONS[r].includes(region)) tracked.push(r);
      else untracked.push(r);
    }
    const connection = env.db().connections.get("amazon");
    return {
      region,
      tracked,
      untracked,
      amazonReconnect: regionChanged && connection !== null && connection.state !== "disconnected",
      criteria: regionChanged ? rebaseCriteria(current.criteria, region, env.db().fx.latest()) : current.criteria,
    };
  }

  return {
    async getSettings() {
      return env.db().settings.get();
    },

    async updateSettings(patch) {
      const db = env.db();
      const current = db.settings.get();
      if (patch.criteria) {
        const errors = validateCriteria(patch.criteria).map((e) => e.message);
        // Deals are compared in the region's currency: a limit in another one (a stale screen) would compare amounts
        // across currencies.
        const currency = REGION_CURRENCY[current.region];
        if (patch.criteria.maxPrice?.currency !== currency) errors.push(`The maximum price must be in ${currency}`);
        if (errors.length > 0) throw new EngineError("invalid_criteria", errors.join("; "));
      }
      const next: Settings = {
        ...current,
        criteria: patch.criteria ?? current.criteria,
        memberships: { ...current.memberships, ...defined(patch.memberships) },
        onboarding: patch.onboarding ? { ...current.onboarding, ...defined(patch.onboarding), updatedAt: env.now() } : current.onboarding,
      };
      db.settings.save(next);
      env.events.data("settings");
      return next;
    },

    async previewStructuralChange(patch) {
      const { untracked, amazonReconnect, criteria } = plan(env.db().settings.get(), patch);
      return { untracked, amazonReconnect, criteria };
    },

    async saveStructuralSettings(patch) {
      if (env.jobs.busy()) throw new EngineError("busy");
      const db = env.db();
      const prev = db.settings.get();
      const p = plan(prev, patch);
      const next: Settings = { ...prev, region: p.region, trackedRetailers: p.tracked, criteria: p.criteria };
      if (p.amazonReconnect) {
        const tokens = await db.connections.getTokens("amazon");
        if (env.jobs.busy()) throw new EngineError("busy"); // a job may have started while we awaited
        db.connections.remove("amazon");
        if (tokens) o.deregisterAmazon(tokens);
      }
      db.tx(() => {
        db.settings.save(next);
        db.maintenance.afterSettingsSaved(prev, next, env.now());
      });
      env.events.data(...ALL_TOPICS);
      return next;
    },
  };
}
