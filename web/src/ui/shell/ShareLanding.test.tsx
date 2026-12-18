import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OnboardingState } from "../../engine/api";
import { EngineProvider } from "../engine/provider";
import { createSampleEngine, type SampleEngine } from "../engine/sample";
import { handleShareTarget, rememberShareOrigin } from "../engine/shareInbox";
import { AppRoutes } from "../routes";

let at = "";
function Probe() {
  const l = useLocation();
  useEffect(() => {
    at = l.pathname + l.search;
  });
  return null;
}

let engine: SampleEngine;
beforeEach(() => {
  localStorage.clear();
  at = "";
});
afterEach(() => {
  engine?.sample.dispose();
  vi.unstubAllGlobals();
});

async function make(onboarding: OnboardingState["status"]) {
  engine = createSampleEngine({ storage: null, speed: 50, preset: "onboarded", reset: true });
  await engine.init({ getTurnstileToken: async () => "t" });
  await engine.updateSettings({ onboarding: { status: onboarding } });
  return engine;
}

function renderApp(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <EngineProvider engine={engine}>
        <AppRoutes />
        <Probe />
      </EngineProvider>
    </MemoryRouter>,
  );
}

/** A Cache Storage stand-in for the share inbox. */
function stubCaches() {
  const entries = new Map<string, Response>();
  const cache = {
    match: vi.fn(async (k: string) => entries.get(k)?.clone()),
    put: async (k: string, r: Response) => void entries.set(k, r),
    delete: async (k: string) => entries.delete(k),
    keys: async () => [...entries.keys()].map((k) => new Request(k)),
  };
  vi.stubGlobal("caches", { open: async () => cache, delete: async () => true });
  return entries;
}

async function share(url: string) {
  const scope = new URL(import.meta.env.BASE_URL, location.origin).href;
  const form = new FormData();
  form.set("url", url);
  const res = await handleShareTarget(new Request(scope + "share-target", { method: "POST", body: form }), caches, scope, Date.now());
  return new URL(res.headers.get("location")!).hash.slice(1);
}

describe("share landing", () => {
  it("sends a reconnect begun in Settings back to Settings, and never touches the setup status", async () => {
    await make("finished");
    const entries = stubCaches();
    // Settings › Stores › Reconnect Amazon: the sheet began the sign-in there.
    rememberShareOrigin("settings");
    await engine.amazonBegin();
    const landing = await share("https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANxyz");
    expect(landing).toBe("/connect/amazon?share=1");

    renderApp(landing);
    expect(await screen.findByText("Amazon connected", {}, { timeout: 4000 })).toBeTruthy();
    // The sheet read the share once; the flag has left the URL, so a reload won't read it again.
    await waitFor(() => expect(at).toBe("/settings/stores"));
    expect(entries.size).toBe(0);
    expect((await engine.listConnections()).find((c) => c.provider === "amazon")?.state).toBe("connected");
    expect((await engine.getSettings()).onboarding.status).toBe("finished");
  }, 10_000);

  it("sends a sign-in begun in setup back to setup", async () => {
    await make("in_progress");
    stubCaches();
    rememberShareOrigin("setup");
    renderApp("/connect/amazon?share=1");
    await waitFor(() => expect(at).toBe("/setup/connect?connect=amazon&share=1"));
  });

  it("without a remembered start, goes by the setup status", async () => {
    await make("finished");
    stubCaches();
    renderApp("/connect/amazon?share=1");
    await waitFor(() => expect(at).toBe("/settings/stores?connect=amazon&share=1"));
    act(() => engine.sample.dispose());

    await make("in_progress");
    renderApp("/connect/amazon?share=1");
    await waitFor(() => expect(at).toBe("/setup/connect?connect=amazon&share=1"));
    act(() => engine.sample.dispose());

    // The old "Set up later" resumes setup, so its sign-ins go back to setup too.
    await make("deferred");
    renderApp("/connect/amazon?share=1");
    await waitFor(() => expect(at).toBe("/setup/connect?connect=amazon&share=1"));
  });
});
