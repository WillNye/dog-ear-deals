import { defaultCriteria } from "../../core";
import type * as C from "../../core";
import type { SettingsRepo } from "../api";
import type { DbContext } from "../context";
import type { Row } from "../driver";

const toMembership = (v: unknown): boolean | null => (v === null || v === undefined ? null : v === 1);
const fromMembership = (v: boolean | null): number | null => (v === null ? null : v ? 1 : 0);

function toSettings(r: Row): C.Settings {
  return {
    region: r.region as C.RegionCode,
    trackedRetailers: JSON.parse(r.tracked_retailers as string) as C.RetailerCode[],
    criteria: {
      maxPrice: { amount: r.max_price_minor as number, currency: r.max_price_currency as C.CurrencyCode },
      minDiscountPct: r.min_discount_pct as number,
    },
    memberships: {
      kindleUnlimited: toMembership(r.kindle_unlimited),
      audiblePlus: toMembership(r.audible_plus),
      koboPlus: toMembership(r.kobo_plus),
    },
    onboarding: JSON.parse(r.onboarding as string) as C.OnboardingState,
  };
}

export function createSettingsRepo(ctx: DbContext): SettingsRepo {
  const save = (next: C.Settings): void => {
    const tracked = [...new Set(next.trackedRetailers)];
    ctx.sql.run(
      `INSERT INTO settings(id, region, tracked_retailers, max_price_minor, max_price_currency, min_discount_pct,
                            kindle_unlimited, audible_plus, kobo_plus, onboarding, updated_at)
       VALUES (1, $region, $tracked, $maxMinor, $maxCurrency, $minPct, $ku, $ap, $kp, $onboarding, $now)
       ON CONFLICT(id) DO UPDATE SET
         region = excluded.region, tracked_retailers = excluded.tracked_retailers,
         max_price_minor = excluded.max_price_minor, max_price_currency = excluded.max_price_currency,
         min_discount_pct = excluded.min_discount_pct, kindle_unlimited = excluded.kindle_unlimited,
         audible_plus = excluded.audible_plus, kobo_plus = excluded.kobo_plus, onboarding = excluded.onboarding,
         updated_at = excluded.updated_at`,
      {
        $region: next.region,
        $tracked: JSON.stringify(tracked),
        $maxMinor: next.criteria.maxPrice.amount,
        $maxCurrency: next.criteria.maxPrice.currency,
        $minPct: next.criteria.minDiscountPct,
        $ku: fromMembership(next.memberships.kindleUnlimited),
        $ap: fromMembership(next.memberships.audiblePlus),
        $kp: fromMembership(next.memberships.koboPlus),
        $onboarding: JSON.stringify(next.onboarding),
        $now: ctx.now(),
      },
    );
  };

  return {
    get() {
      const row = ctx.sql.get("SELECT * FROM settings WHERE id = 1");
      if (row) return toSettings(row);
      const defaults: C.Settings = {
        region: "us",
        trackedRetailers: [],
        criteria: defaultCriteria("us"),
        memberships: { kindleUnlimited: null, audiblePlus: null, koboPlus: null },
        onboarding: { status: "not_started", step: "welcome", sourcesPicked: [], updatedAt: ctx.now() },
      };
      save(defaults);
      return defaults;
    },
    save,
  };
}
