/**
 * `#/lab`: the risk-gate harness. On real phones it proves the proxy session, every retailer sign-in, streamed
 * library fetches, Amazon sign-in via clipboard (iPhone) and the share sheet (Android), and SQLite on OPFS.
 * TEMPORARY: tokens live unencrypted in localStorage (labStore); Plan 4 replaces all of this.
 * Never log tokens, codes, emails or passwords.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AMAZON_LOCALES,
  buildDeviceSerial,
  buildOAuthUrl,
  createCodeVerifier,
  extractAuthCode,
  isAmazonLocale,
  type AmazonLocale,
} from "../amazon/oauth";
import type { FxResponse, OpRequest } from "../schema/generated";
import { ProxyTransport, type Transport } from "../transport/proxyTransport";
import { SessionManager } from "../transport/session";
import "./lab.css";
import {
  PENDING_AMAZON_TTL_MS,
  addResult,
  dropTokens,
  exportResults,
  forgetEverything,
  loadLab,
  saveTokens,
  setPendingAmazon,
  takePendingAmazon,
  type LabState,
  type Provider,
  type Tallies,
} from "./labStore";
import { opfsCheck, type OpfsResult } from "./opfsCheck";
import { clearShareInbox, readShareInbox } from "../ui/engine/shareInbox";
import { TurnstileTokens } from "../ui/engine/turnstile";

export interface LabDeps {
  proxyUrl: string;
  turnstileSiteKey: string;
  turnstile: TurnstileTokens | null;
  transport: Transport;
  checkSession: () => Promise<void>;
  fetchFx: () => Promise<FxResponse>;
  opfsCheck: () => Promise<OpfsResult>;
  readShareInbox: () => Promise<string | null>;
  clearShareInbox: () => Promise<void>;
  clipboard: { readText: () => Promise<string>; writeText: (text: string) => Promise<void> };
  openTab: (url: string) => void;
  now: () => number;
}

const KOBO_POLL_MS = 5_000;
const KOBO_POLL_LIMIT_MS = 10 * 60 * 1000;
const EXPIRED_MESSAGE = "The Amazon sign-in expired after 15 minutes. Tap Start sign-in to try again.";

function envString(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
}

/** Without a proxy URL nothing may be sent anywhere (a relative URL would post tokens to the site's own host). */
const unconfiguredTransport: Transport = {
  async *op() {
    yield { type: "error", code: "disabled", message: "proxy not configured", retryable: false };
  },
};

export function createDefaultDeps(): LabDeps {
  const proxyUrl = envString(import.meta.env.VITE_PROXY_URL);
  const turnstileSiteKey = envString(import.meta.env.VITE_TURNSTILE_SITEKEY);
  const turnstile = turnstileSiteKey ? new TurnstileTokens(turnstileSiteKey) : null;
  const sessions = new SessionManager({
    proxyUrl,
    getTurnstileToken: () => (turnstile ? turnstile.getToken() : Promise.reject(new Error("turnstile_not_configured"))),
  });
  return {
    proxyUrl,
    turnstileSiteKey,
    turnstile,
    transport: proxyUrl ? new ProxyTransport({ proxyUrl, sessions }) : unconfiguredTransport,
    checkSession: async () => {
      if (!proxyUrl) throw new Error("proxy_not_configured");
      await sessions.getSession();
    },
    fetchFx: async () => {
      if (!proxyUrl) throw new Error("proxy_not_configured");
      const res = await fetch(`${proxyUrl}/v1/fx`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as FxResponse;
    },
    opfsCheck,
    readShareInbox: () => readShareInbox(),
    clearShareInbox,
    clipboard: {
      readText: () => navigator.clipboard.readText(),
      writeText: (text) => navigator.clipboard.writeText(text),
    },
    openTab: (url) => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
    now: () => Date.now(),
  };
}

function emptyTallies(): Tallies {
  return { items: 0, checkpoints: 0, heartbeats: 0, resumes: 0, tokens: 0, progress: 0, warnings: 0 };
}

interface StreamOutcome {
  status: string;
  tallies: Tallies;
  elapsedMs: number;
  items: Record<string, unknown>[];
}

/**
 * Runs one op to completion. `tokens` lines are saved to the lab store the moment they arrive. Only the op name,
 * timings, counts and status are recorded as a result (never args, tokens or item data).
 */
async function runStream(
  deps: LabDeps,
  req: OpRequest,
  opts: {
    signal?: AbortSignal;
    record?: boolean;
    keepItems?: boolean;
    onProgress?: (t: Tallies) => void;
    /** False for ops that must never be sent twice (sign-ins, registration, activation). Default true. */
    idempotent?: boolean;
  } = {},
): Promise<StreamOutcome> {
  const started = deps.now();
  const tallies = emptyTallies();
  const items: Record<string, unknown>[] = [];
  let status = "aborted";
  const progress = () => opts.onProgress?.({ ...tallies });
  try {
    const lines = deps.transport.op(req, {
      signal: opts.signal,
      idempotent: opts.idempotent,
      onEvent: (e) => {
        if (e.type === "heartbeat") tallies.heartbeats += 1;
        else if (e.type === "resume") tallies.resumes += 1;
        progress();
      },
    });
    for await (const line of lines) {
      switch (line.type) {
        case "item":
          tallies.items += 1;
          if (opts.keepItems) items.push(line.data);
          break;
        case "checkpoint":
          tallies.checkpoints += 1;
          break;
        case "heartbeat":
          tallies.heartbeats += 1;
          break;
        case "progress":
          tallies.progress += 1;
          break;
        case "warning":
          tallies.warnings += 1;
          break;
        case "tokens":
          tallies.tokens += 1;
          saveTokens(line.provider, line.tokens);
          break;
        case "done":
          status = "done";
          break;
        case "error":
          status = `error: ${line.code}`;
          break;
      }
      progress();
    }
  } catch {
    status = "error: exception";
  }
  const elapsedMs = deps.now() - started;
  if (opts.record !== false) {
    addResult({
      op: req.op,
      at: new Date(started).toISOString(),
      elapsedMs,
      status,
      items: tallies.items,
      tallies: { ...tallies },
    });
  }
  return { status, tallies, elapsedMs, items };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : "failed";
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function amazonLocaleOf(tokens: Record<string, unknown> | undefined): AmazonLocale | null {
  const locale = tokens?.locale;
  return typeof locale === "string" && isAmazonLocale(locale) ? locale : null;
}

function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

interface SectionProps {
  deps: LabDeps;
  lab: LabState;
  refresh: () => void;
  locale: AmazonLocale;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function ProxySection({ deps }: { deps: LabDeps }) {
  const turnstileEl = useRef<HTMLDivElement>(null);
  const [turnstileStatus, setTurnstileStatus] = useState(
    deps.turnstile ? "Loading Turnstile…" : "Turnstile not configured (VITE_TURNSTILE_SITEKEY)",
  );
  const [session, setSession] = useState("not checked");
  const [fx, setFx] = useState("not fetched");

  useEffect(() => {
    const ts = deps.turnstile;
    const el = turnstileEl.current;
    if (!ts || !el) return;
    ts.setStatusListener(setTurnstileStatus);
    ts.mount(el).catch(() => undefined);
    return () => ts.unmount();
  }, [deps.turnstile]);

  async function checkSession() {
    setSession("checking…");
    const started = deps.now();
    let status = "done";
    try {
      await deps.checkSession();
      setSession(`OK at ${new Date(deps.now()).toLocaleTimeString()}`);
    } catch (e) {
      status = `error: ${errorText(e)}`;
      setSession(`failed: ${errorText(e)}`);
    }
    addResult({ op: "session", at: new Date(started).toISOString(), elapsedMs: deps.now() - started, status });
  }

  async function fetchFx() {
    setFx("fetching…");
    const started = deps.now();
    try {
      const rates = await deps.fetchFx();
      const currencies = Object.keys(rates.perEur).length;
      const usd = rates.perEur.USD;
      setFx(`${rates.date}: ${currencies} currencies${usd ? ` · 1 EUR = ${usd} USD` : ""}`);
      addResult({
        op: "fx",
        at: new Date(started).toISOString(),
        elapsedMs: deps.now() - started,
        status: "done",
        detail: { date: rates.date, currencies },
      });
    } catch (e) {
      setFx(`failed: ${errorText(e)}`);
      addResult({ op: "fx", at: new Date(started).toISOString(), elapsedMs: deps.now() - started, status: `error: ${errorText(e)}` });
    }
  }

  return (
    <Section id="lab-proxy" title="Proxy">
      <p>
        Proxy URL: <code>{deps.proxyUrl || "not configured (VITE_PROXY_URL)"}</code>
      </p>
      <div ref={turnstileEl} />
      <p className="muted" role="status">
        {turnstileStatus}
      </p>
      <div className="row">
        <button type="button" onClick={checkSession}>
          Check session
        </button>
        <span>Session: {session}</span>
      </div>
      <div className="row">
        <button type="button" onClick={fetchFx}>
          Fetch FX
        </button>
        <span>FX: {fx}</span>
      </div>
    </Section>
  );
}

interface Candidate {
  verifier: string;
  serial: string;
  locale: AmazonLocale;
  url: string;
}

function AmazonSection({
  deps,
  lab,
  refresh,
  locale,
  setLocale,
}: SectionProps & { setLocale: (l: AmazonLocale) => void }) {
  const [message, setMessage] = useState("");
  const [pasted, setPasted] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const [busy, setBusy] = useState(false);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [prepared, setPrepared] = useState(0);
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const shareHandled = useRef(false);

  // The verifier, serial and URL are prepared ahead of the tap, so Start can open the tab synchronously inside
  // the click (phones block tabs opened after an await). They are stored only when Start is tapped.
  useEffect(() => {
    let live = true;
    const verifier = createCodeVerifier();
    const serial = buildDeviceSerial();
    void buildOAuthUrl({ locale, codeVerifier: verifier, serial }).then((url) => {
      if (live) setCandidate({ verifier, serial, locale, url });
    });
    return () => {
      live = false;
    };
  }, [locale, prepared]);

  const register = useCallback(
    async (code: string) => {
      const { pending, expired } = takePendingAmazon(deps.now());
      if (expired) {
        refresh();
        setMessage(EXPIRED_MESSAGE);
        return;
      }
      if (!pending) {
        setMessage("No Amazon sign-in in progress. Tap Start sign-in first.");
        return;
      }
      setBusy(true);
      setMessage("Registering this device with Amazon…");
      const out = await runStream(
        deps,
        {
          op: "amazon.register",
          v: 1,
          locale: pending.locale,
          args: { code, codeVerifier: pending.verifier, serial: pending.serial },
        },
        { idempotent: false },
      );
      if (out.status === "done" && out.tallies.tokens > 0) {
        setPendingAmazon(undefined);
        setPasted("");
        setShowPaste(false);
        setMessage(`Amazon connected (${pending.locale}).`);
      } else {
        setMessage(`Amazon registration failed (${out.status}). If it keeps failing, start sign-in again.`);
      }
      setBusy(false);
      refresh();
    },
    [deps, refresh],
  );

  // Android share sheet: the service worker now redirects shares to the app (#/connect/amazon?share=1), not here.
  // Opening /lab?share=1 by hand still reads the inbox, for testing a shared page in the lab.
  useEffect(() => {
    if (shareHandled.current) return;
    if (new URLSearchParams(location.search).get("share") !== "1") return;
    shareHandled.current = true;
    void (async () => {
      const shared = await deps.readShareInbox().catch(() => null);
      navigate("/lab", { replace: true });
      const code = shared ? extractAuthCode(shared) : null;
      if (!code) {
        setShowPaste(true);
        setMessage("The shared page had no Amazon sign-in code. Share the “Page not found” page, or paste its address below.");
        return;
      }
      await register(code);
    })();
  }, [location.search, deps, navigate, register]);

  function start() {
    if (!candidate || candidate.locale !== locale) {
      setMessage("Preparing sign-in… tap Start sign-in again in a moment.");
      return;
    }
    setPendingAmazon({
      verifier: candidate.verifier,
      serial: candidate.serial,
      locale: candidate.locale,
      startedAt: deps.now(),
    });
    deps.openTab(candidate.url);
    setSignInUrl(candidate.url);
    setCandidate(null);
    setPrepared((n) => n + 1); // a fresh verifier for any later attempt
    refresh();
    setMessage(
      "Amazon sign-in opened in a new tab. After signing in, Amazon shows “Page not found”. " +
        "iPhone: copy that page's address, come back and tap Continue. Android (installed app): Share → Dog-Ear Deals.",
    );
  }

  async function onContinue() {
    const { pending, expired } = takePendingAmazon(deps.now());
    if (expired) {
      refresh();
      setMessage(EXPIRED_MESSAGE);
      return;
    }
    if (!pending) {
      setMessage("No Amazon sign-in in progress. Tap Start sign-in first.");
      return;
    }
    let code: string | null;
    try {
      code = extractAuthCode(await deps.clipboard.readText());
    } catch {
      code = null;
    }
    if (!code) {
      setShowPaste(true);
      setMessage("Couldn't find the Amazon “Page not found” address on the clipboard. Paste it below.");
      return;
    }
    await register(code);
  }

  async function usePasted(e: FormEvent) {
    e.preventDefault();
    const code = extractAuthCode(pasted);
    if (!code) {
      setMessage("That isn't the Amazon “Page not found” address (it must contain /ap/maplanding and a code).");
      return;
    }
    await register(code);
  }

  async function deregister() {
    const tokens = loadLab().tokens.amazon;
    if (!tokens) return;
    setBusy(true);
    setMessage("Deregistering this device from Amazon…");
    const out = await runStream(
      deps,
      {
        op: "amazon.deregister",
        v: 1,
        locale: amazonLocaleOf(tokens) ?? locale,
        args: {},
        tokens: { amazon: tokens },
      },
      { idempotent: false },
    );
    if (out.status === "done") {
      dropTokens("amazon");
      setMessage("Amazon device deregistered.");
    } else {
      setMessage(`Deregister failed (${out.status}).`);
    }
    setBusy(false);
    refresh();
  }

  const pending = lab.pendingAmazon;
  return (
    <Section id="lab-amazon" title="Amazon">
      <label>
        Amazon locale
        <select value={locale} onChange={(e) => isAmazonLocale(e.target.value) && setLocale(e.target.value)}>
          {Object.entries(AMAZON_LOCALES).map(([key, entry]) => (
            <option key={key} value={key}>
              {key} (amazon.{entry.domain})
            </option>
          ))}
        </select>
      </label>
      <p className="muted">
        {lab.tokens.amazon ? `Connected (${amazonLocaleOf(lab.tokens.amazon) ?? "?"}).` : "Not connected."}{" "}
        {pending
          ? `Sign-in pending (${pending.locale}) since ${new Date(pending.startedAt).toLocaleTimeString()}, ` +
            `expires ${new Date(pending.startedAt + PENDING_AMAZON_TTL_MS).toLocaleTimeString()}.`
          : ""}
      </p>
      <div className="row">
        <button type="button" onClick={start} disabled={busy}>
          Start sign-in
        </button>
        <button type="button" onClick={onContinue} disabled={busy}>
          Continue
        </button>
        <button type="button" onClick={deregister} disabled={busy || !lab.tokens.amazon}>
          Deregister
        </button>
      </div>
      {signInUrl && (
        <p className="muted">
          No tab opened?{" "}
          <a href={signInUrl} target="_blank" rel="noopener noreferrer">
            Open Amazon sign-in
          </a>
        </p>
      )}
      {showPaste && (
        <form onSubmit={usePasted} aria-label="Paste Amazon address">
          <label>
            Amazon “Page not found” address
            <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} autoComplete="off" />
          </label>
          <button type="submit" disabled={busy}>
            Use pasted address
          </button>
        </form>
      )}
      <p role="status">{message}</p>
    </Section>
  );
}

function PasswordSignIn(props: {
  deps: LabDeps;
  refresh: () => void;
  locale: AmazonLocale;
  title: string;
  op: "chirp.signIn" | "librofm.signIn";
  userArg: "email" | "username";
}) {
  const { deps, refresh, locale, title, op, userArg } = props;
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const secret = password;
    setPassword(""); // cleared at once; never stored
    setBusy(true);
    setMessage("Signing in…");
    const out = await runStream(deps, { op, v: 1, locale, args: { [userArg]: user, password: secret } }, { idempotent: false });
    setMessage(out.status === "done" && out.tallies.tokens > 0 ? `${title} connected.` : `${title} sign-in failed (${out.status}).`);
    setBusy(false);
    refresh();
  }

  return (
    <form onSubmit={submit} aria-label={`${title} sign-in`}>
      <h3>{title}</h3>
      <label>
        Email
        <input type="email" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" required />
      </label>
      <label>
        Password
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      <div className="row">
        <button type="submit" disabled={busy}>
          Sign in
        </button>
      </div>
      <p role="status">{message}</p>
    </form>
  );
}

interface KoboActivation {
  code: string;
  activationUrl: string;
  pollUrl: string;
  deviceId: string;
  serialNumber: string;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function KoboSection({ deps, lab, refresh, locale }: SectionProps) {
  const [activation, setActivation] = useState<KoboActivation | null>(null);
  const [message, setMessage] = useState("");
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function start() {
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setRunning(true);
    setActivation(null);
    setMessage("Starting Kobo activation…");
    const begun = await runStream(deps, { op: "kobo.activateStart", v: 1, locale, args: {} }, {
      signal: ac.signal,
      keepItems: true,
      idempotent: false,
    });
    const data = begun.items[0] ?? {};
    const activationUrl = httpsUrl(data.activationUrl);
    const { code, pollUrl, deviceId, serialNumber } = data;
    if (
      begun.status !== "done" ||
      !activationUrl ||
      typeof code !== "string" ||
      typeof pollUrl !== "string" ||
      typeof deviceId !== "string" ||
      typeof serialNumber !== "string"
    ) {
      setMessage(`Kobo activation failed to start (${begun.status}).`);
      setRunning(false);
      return;
    }
    const current = { code, activationUrl, pollUrl, deviceId, serialNumber };
    setActivation(current);
    setMessage("Open the activation link, sign in to Kobo and enter the code. Checking every 5 seconds…");

    const started = deps.now();
    let polls = 0;
    let status = "timeout";
    while (!ac.signal.aborted && deps.now() - started < KOBO_POLL_LIMIT_MS) {
      await sleep(KOBO_POLL_MS, ac.signal);
      if (ac.signal.aborted) break;
      polls += 1;
      const out = await runStream(
        deps,
        { op: "kobo.activatePoll", v: 1, locale, args: { pollUrl, deviceId, serialNumber } },
        { signal: ac.signal, keepItems: true, record: false, idempotent: false },
      );
      if (out.items.some((i) => i.status === "complete")) {
        status = "done";
        break;
      }
      if (out.status !== "done") {
        status = out.status;
        break;
      }
    }
    if (ac.signal.aborted && status === "timeout") status = "aborted";
    addResult({
      op: "kobo.activatePoll",
      at: new Date(started).toISOString(),
      elapsedMs: deps.now() - started,
      status,
      detail: { polls },
    });
    setMessage(
      status === "done"
        ? "Kobo connected."
        : status === "timeout"
          ? "Kobo activation timed out after 10 minutes."
          : `Kobo activation stopped (${status}).`,
    );
    setRunning(false);
    refresh();
  }

  return (
    <Section id="lab-kobo" title="Kobo">
      <p className="muted">{lab.tokens.kobo ? "Connected." : "Not connected."}</p>
      <div className="row">
        <button type="button" onClick={start} disabled={running}>
          Start
        </button>
        {running && (
          <button type="button" onClick={() => controller.current?.abort()}>
            Stop
          </button>
        )}
      </div>
      {activation && (
        <p>
          Code: <span className="code">{activation.code}</span>
          <br />
          <a href={activation.activationUrl} target="_blank" rel="noopener noreferrer">
            Open Kobo activation
          </a>
        </p>
      )}
      <p role="status">{message}</p>
    </Section>
  );
}

const RETAILERS: { op: string; label: string; provider: Provider }[] = [
  { op: "audible.library", label: "Audible", provider: "amazon" },
  { op: "kindle.library", label: "Kindle", provider: "amazon" },
  { op: "chirp.library", label: "Chirp", provider: "chirp" },
  { op: "librofm.library", label: "Libro.fm", provider: "librofm" },
  { op: "kobo.library", label: "Kobo", provider: "kobo" },
];

interface RunView {
  running: boolean;
  tallies: Tallies;
  status: string;
  elapsedMs: number;
}

function LibraryRun({
  deps,
  refresh,
  locale,
  retailer,
  connected,
}: Omit<SectionProps, "lab"> & { retailer: (typeof RETAILERS)[number]; connected: boolean }) {
  const [view, setView] = useState<RunView | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function run() {
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    const tokens = loadLab().tokens[retailer.provider];
    const opLocale = retailer.provider === "amazon" ? (amazonLocaleOf(tokens) ?? locale) : locale;
    const started = deps.now();
    setView({ running: true, tallies: emptyTallies(), status: "running", elapsedMs: 0 });
    const timer = setInterval(() => {
      setView((v) => (v?.running ? { ...v, elapsedMs: deps.now() - started } : v));
    }, 250);
    const out = await runStream(
      deps,
      {
        op: retailer.op,
        v: 1,
        locale: opLocale,
        args: {},
        ...(tokens ? { tokens: { [retailer.provider]: tokens } } : {}),
      },
      {
        signal: ac.signal,
        onProgress: (tallies) => setView((v) => (v ? { ...v, tallies } : v)),
      },
    );
    clearInterval(timer);
    setView({ running: false, tallies: out.tallies, status: out.status, elapsedMs: out.elapsedMs });
    refresh();
  }

  const t = view?.tallies;
  return (
    <fieldset>
      <legend>{retailer.label} library</legend>
      {!connected && <p className="muted">No {retailer.provider} tokens stored yet.</p>}
      <div className="row">
        <button type="button" onClick={run} disabled={view?.running}>
          Run
        </button>
        {view?.running && (
          <button type="button" onClick={() => controller.current?.abort()}>
            Stop
          </button>
        )}
      </div>
      {view && t && (
        <>
          <p>
            <span>{t.items} items</span> · <span>{seconds(view.elapsedMs)}</span> · <strong>{view.status}</strong>
          </p>
          <p className="muted">
            items {t.items} · checkpoints {t.checkpoints} · heartbeats {t.heartbeats} · resumes {t.resumes} · tokens{" "}
            {t.tokens}
          </p>
        </>
      )}
    </fieldset>
  );
}

function StorageSection({ deps }: { deps: LabDeps }) {
  const [result, setResult] = useState<OpfsResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function check() {
    setBusy(true);
    const started = deps.now();
    const r = await deps.opfsCheck();
    setResult(r);
    setBusy(false);
    addResult({
      op: "storage.opfs",
      at: new Date(started).toISOString(),
      elapsedMs: deps.now() - started,
      status: r.ok ? "done" : "error",
      detail: { ok: r.ok, vfs: r.vfs, counter: r.counter, persisted: r.persisted, error: r.error?.slice(0, 200) ?? null },
    });
  }

  return (
    <Section id="lab-storage" title="Storage">
      <div className="row">
        <button type="button" onClick={check} disabled={busy}>
          Run storage check
        </button>
      </div>
      {result && (
        <p>
          ok: {String(result.ok)} · vfs: {result.vfs} · counter: {result.counter} · persisted:{" "}
          {String(result.persisted)}
          {result.error ? ` · error: ${result.error}` : ""}
        </p>
      )}
      <p className="muted">Reload: the counter should go up.</p>
    </Section>
  );
}

function ExportSection({ deps }: { deps: LabDeps }) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState("");

  async function doExport() {
    const json = exportResults(loadLab(), navigator.userAgent);
    setText(json);
    try {
      await deps.clipboard.writeText(json);
      setMessage("Copied to the clipboard.");
    } catch {
      setMessage("Couldn't copy: select the text below instead.");
    }
  }

  return (
    <Section id="lab-export" title="Export results">
      <p className="muted">Results and this browser's user agent only: no tokens, codes, emails or passwords.</p>
      <div className="row">
        <button type="button" onClick={doExport}>
          Export results
        </button>
      </div>
      <p role="status">{message}</p>
      {text && (
        <label>
          Exported results
          <textarea readOnly value={text} rows={8} />
        </label>
      )}
    </Section>
  );
}

export default function LabPage({ deps: overrides }: { deps?: Partial<LabDeps> }) {
  const [deps] = useState<LabDeps>(() => ({ ...createDefaultDeps(), ...overrides }));
  const [lab, setLab] = useState<LabState>(loadLab);
  const [locale, setLocale] = useState<AmazonLocale>(() => loadLab().pendingAmazon?.locale ?? "us");
  const [confirmForget, setConfirmForget] = useState(false);
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setLab(loadLab()), []);

  async function forget() {
    forgetEverything();
    await deps.clearShareInbox().catch(() => undefined);
    setConfirmForget(false);
    setGeneration((g) => g + 1); // remounts the sections, aborting anything in flight
    refresh();
  }

  const props = { deps, lab, refresh, locale };
  return (
    <main className="lab">
      <h1>Dog-Ear Deals lab</h1>
      <p className="warning" role="note">
        Lab only — tokens stored unencrypted on this device; use Forget everything when done
      </p>
      <div className="row">
        <button type="button" onClick={() => setConfirmForget(true)}>
          Forget everything
        </button>
      </div>
      {confirmForget && (
        <div className="row" role="group" aria-label="Confirm forget">
          <span>
            Deletes the lab's tokens and results on this device. Deregister Amazon first, or the device stays on your
            Amazon account.
          </span>
          <button type="button" onClick={forget}>
            Yes, forget everything
          </button>
          <button type="button" onClick={() => setConfirmForget(false)}>
            Cancel
          </button>
        </div>
      )}
      <div key={generation}>
        <ProxySection deps={deps} />
        <AmazonSection {...props} setLocale={setLocale} />
        <Section id="lab-password" title="Chirp / Libro.fm">
          <PasswordSignIn deps={deps} refresh={refresh} locale={locale} title="Chirp" op="chirp.signIn" userArg="email" />
          <PasswordSignIn
            deps={deps}
            refresh={refresh}
            locale={locale}
            title="Libro.fm"
            op="librofm.signIn"
            userArg="username"
          />
        </Section>
        <KoboSection {...props} />
        <Section id="lab-libraries" title="Libraries">
          {RETAILERS.map((r) => (
            <LibraryRun
              key={r.op}
              deps={deps}
              refresh={refresh}
              locale={locale}
              retailer={r}
              connected={Boolean(lab.tokens[r.provider])}
            />
          ))}
        </Section>
        <StorageSection deps={deps} />
        <ExportSection deps={deps} />
      </div>
    </main>
  );
}
