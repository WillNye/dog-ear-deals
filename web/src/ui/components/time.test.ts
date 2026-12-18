import { describe, expect, it } from "vitest";
import { ago, clock, dateTime, firstOfNextMonth, fullDate, shortDate, timeOrDate } from "./time";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Local times, so "today" and "yesterday" follow the test machine's calendar like the app's.
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).getTime();

describe("time", () => {
  it("says how long ago in one style everywhere", () => {
    const now = at(2026, 11, 11, 12);
    expect(ago(now - 20_000, now)).toBe("just now");
    expect(ago(now - 5 * 60_000, now)).toBe("5m ago");
    expect(ago(now - 2 * HOUR, now)).toBe("2h ago");
    expect(ago(now - 26 * HOUR, now)).toBe("1d ago");
    expect(ago(now - 9 * DAY, now)).toBe("9d ago");
    expect(ago(now - 42 * DAY, now)).toBe("6w ago");
    expect(ago(now - 100 * DAY, now)).toBe("3mo ago");
    expect(ago(now - 800 * DAY, now)).toBe("2y ago");
  });

  it("writes dates in the region's order, in English", () => {
    const t = at(2026, 11, 2);
    expect(shortDate(t, "us")).toBe("Dec 2");
    expect(shortDate(t, "uk")).toBe("2 Dec");
    expect(shortDate(t, "de")).toBe("2 Dec");
    expect(shortDate(t, null)).toBe("Dec 2");
    expect(shortDate(at(2025, 11, 2), "us", t)).toBe("Dec 2, 2025");
    expect(fullDate(t, "uk")).toBe("2 Dec 2026");
    expect(fullDate(t, "us")).toBe("Dec 2, 2026");
  });

  it("writes times with the region's 12-hour clock, and days relative to today", () => {
    const now = at(2026, 11, 11, 15);
    expect(clock(at(2026, 11, 11, 9, 2), "us")).toBe("9:02 AM");
    expect(clock(at(2026, 11, 11, 21, 40), "uk")).toMatch(/^9:40\spm$/);
    expect(dateTime(at(2026, 11, 11, 9, 2), now, "us")).toBe("Today, 9:02 AM");
    expect(dateTime(at(2026, 11, 10, 21, 15), now, "us")).toBe("Yesterday, 9:15 PM");
    expect(dateTime(at(2026, 11, 8, 7, 48), now, "us")).toBe("Dec 8, 7:48 AM");
    expect(timeOrDate(at(2026, 11, 11, 9, 2), now, "us")).toBe("9:02 AM");
    expect(timeOrDate(at(2026, 11, 9, 9, 2), now, "us")).toBe("Dec 9");
    expect(firstOfNextMonth(now, "us")).toBe("Jan 1");
    expect(firstOfNextMonth(now, "uk")).toBe("1 Jan");
  });
});
