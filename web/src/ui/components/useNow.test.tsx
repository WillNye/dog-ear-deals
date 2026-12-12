import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNow } from "./useNow";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

describe("useNow", () => {
  it("ticks every interval while active", () => {
    const { result } = renderHook(() => useNow(1000));
    expect(result.current).toBe(1_000_000);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(1_001_000);
  });

  it("stands still while inactive and catches up as soon as it is active again", () => {
    const { result, rerender } = renderHook(({ active }) => useNow(60_000, active), { initialProps: { active: false } });
    act(() => vi.advanceTimersByTime(5 * 60_000));
    expect(result.current).toBe(1_000_000);
    rerender({ active: true });
    act(() => vi.advanceTimersByTime(0));
    expect(result.current).toBe(1_300_000);
  });
});
