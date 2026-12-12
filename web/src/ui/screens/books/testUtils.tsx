// Test helpers for the Wishlist and Library screens (imported only by *.test.tsx).
import { render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { EngineApi, EngineEvent, EngineListener } from "../../../engine/api";
import { ToastProvider, clearCollectionCache } from "../../components";
import { EngineProvider } from "../../engine/provider";
import { createSampleEngine, type SampleEngine } from "../../engine/sample";

export const loc = { pathname: "", search: "" };
function Probe() {
  const l = useLocation();
  useEffect(() => {
    loc.pathname = l.pathname;
    loc.search = l.search;
  }, [l]);
  return null;
}

export function renderScreen(ui: ReactNode, engine: EngineApi, url: string) {
  clearCollectionCache();
  return render(
    <MemoryRouter initialEntries={[url]}>
      <EngineProvider engine={engine}>
        <ToastProvider>
          {ui}
          <Probe />
        </ToastProvider>
      </EngineProvider>
    </MemoryRouter>,
  );
}

export function sampleEngine(preset: "onboarded" | "fresh" = "onboarded"): SampleEngine {
  return createSampleEngine({ storage: null, preset, speed: 50 });
}

/** An engine whose methods are given per test; anything else rejects. `emit` fires an engine event. */
export function fakeEngine(methods: Partial<EngineApi>): EngineApi & { emit: (e: EngineEvent) => void } {
  const listeners = new Set<EngineListener>();
  const base: Partial<EngineApi> = {
    subscribe: async (l) => {
      listeners.add(l);
      return listeners.size;
    },
    unsubscribe: async () => {},
    getJob: async () => null,
    getRunGate: async () => ({ state: "ready", nextCheckAt: null, lastSucceededAt: null, retailers: [] }),
  };
  const all = { ...base, ...methods };
  const target = {
    emit: (e: EngineEvent) => listeners.forEach((l) => l(e)),
  };
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) return t[prop as keyof typeof t];
      if (prop in all) return all[prop as keyof EngineApi];
      return () => Promise.reject(new Error(`not in fake: ${prop}`));
    },
  }) as unknown as EngineApi & { emit: (e: EngineEvent) => void };
}

/** Make useIsDesktop() true (jsdom has no matchMedia). Returns a restore function. */
export function asDesktop(): () => void {
  const prev = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("min-width: 900px"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = prev;
  };
}
