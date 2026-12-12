/** Engine data hooks shared by the setup screens, the checklist card and the home redirect. */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { DataTopic, EngineApi, OnboardingState } from "../../../engine/api";
import { useIsDesktop } from "../../components";
import { useEngineRefresh } from "../../engine/events";
import { useEngine } from "../../engine/provider";

export interface Query<T> {
  data: T | undefined;
  error: unknown;
  /** True until the first answer (or error) for the current key. */
  loading: boolean;
  reload: () => void;
}

/**
 * Runs `load` against the engine, and again whenever a `data` event names one of `topics` (throttled, through the
 * shared useEngineRefresh) or `key` changes. The last good data stays visible while a refetch runs.
 */
export function useEngineQuery<T>(load: (engine: EngineApi) => Promise<T>, topics: readonly DataTopic[], key = ""): Query<T> {
  const engine = useEngine();
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const [tick, setTick] = useState(0);
  const revision = useEngineRefresh(topics);
  const [state, setState] = useState<{ data?: T; error?: unknown; doneKey: string | null }>({ doneKey: null });

  useEffect(() => {
    let live = true;
    loadRef.current(engine).then(
      (data) => live && setState({ data, doneKey: key }),
      (error: unknown) => live && setState((s) => ({ ...s, error, doneKey: key })),
    );
    return () => {
      live = false;
    };
  }, [engine, key, tick, revision]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: state.data, error: state.error, loading: state.doneKey !== key, reload };
}

/** Saving setup progress and leaving setup. */
export function useSetup() {
  const engine = useEngine();
  const navigate = useNavigate();
  // Saving a step marks setup in progress, but never takes a finished setup back: only the first check finishes it,
  // and a reader back in setup later (a reconnect, the checklist) must still land on Deals next time.
  const save = useCallback(
    async (patch: Partial<OnboardingState>) => {
      const s = await engine.getSettings();
      const status = s.onboarding.status === "finished" ? "finished" : "in_progress";
      return engine.updateSettings({ onboarding: { status, ...patch } });
    },
    [engine],
  );
  /** "Set up later": opens the app with the setup checklist. Never loses anything. */
  const later = useCallback(async () => {
    try {
      const s = await engine.getSettings();
      if (s.onboarding.status !== "finished") await engine.updateSettings({ onboarding: { status: "deferred" } });
    } catch {
      // Leaving setup never fails: the worst case is that setup reopens at its step next time.
    } finally {
      navigate("/deals", { replace: true });
    }
  }, [engine, navigate]);
  return { save, later };
}

/** "phone" on phones, "device" on desktop: "Everything stays on this phone." */
export function useDevice(): "phone" | "device" {
  return useIsDesktop() ? "device" : "phone";
}

// ---- small persisted UI flags ---------------------------------------------------------------------------------------
export function readFlag(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writeFlag(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the flag lasts for this visit only.
  }
}
export const FLAG = {
  checklistHidden: "dogear.setupChecklist.hidden",
  installDismissed: "dogear.installNudge.dismissed",
  deferredProviders: "dogear.setup.later",
  amazonUrl: "dogear.setup.amazonUrl",
} as const;
