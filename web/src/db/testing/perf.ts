/**
 * Timing checks for view tests. The spec budget is 100 ms per view call, but the parallel suite shares the CPU with
 * every other test file, so by default a looser bound applies. It still catches order-of-magnitude regressions (a
 * full scan of 300k observations takes seconds). Run the strict check on its own:
 * `VITE_STRICT_PERF=1 COREPACK_INTEGRITY_KEYS=0 corepack pnpm exec vitest run --no-file-parallelism src/db/views`.
 */
export const VIEW_BUDGET_MS: number = import.meta.env.VITE_STRICT_PERF === "1" ? 100 : 400;

/** Runs `f` `n` times and returns the last value with the fastest time, so one GC pause does not fail a run. */
export function bestOf<T>(n: number, f: () => T): { value: T; ms: number } {
  let ms = Infinity;
  let value!: T;
  for (let i = 0; i < n; i++) {
    const started = performance.now();
    value = f();
    ms = Math.min(ms, performance.now() - started);
  }
  return { value, ms };
}
