import { ArrowUpRight, Check, Clipboard, Clock, Plus, Smartphone, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConnectionView } from "../../../engine/api";
import { Button, ErrorCard, Sheet, cx, useNow } from "../../components";
import { useEngine } from "../../engine/provider";
import { readShareInbox, rememberShareOrigin, type ShareOrigin } from "../../engine/shareInbox";
import styles from "./Connect.module.css";
import { FLAG, useDevice } from "./hooks";
import { signInFailure } from "./PasswordSheet";
import { isStandalone, manualInstallSteps, platform, useInstall } from "./install";
import shared from "./Onboarding.module.css";

type Problem =
  | { kind: "wrong" }
  | { kind: "expired" }
  | { kind: "clipboard" }
  | { kind: "other"; message: string };

function readUrl(): string | null {
  try {
    return sessionStorage.getItem(FLAG.amazonUrl);
  } catch {
    return null;
  }
}
function keepUrl(url: string | null) {
  try {
    if (url) sessionStorage.setItem(FLAG.amazonUrl, url);
    else sessionStorage.removeItem(FLAG.amazonUrl);
  } catch {
    // Without session storage, Reopen starts a fresh sign-in instead.
  }
}

/** Opens `url` in a new tab. The tab is opened synchronously (inside the tap) so popup blockers allow it. */
function openTab(): (url: string) => boolean {
  let w: Window | null = null;
  try {
    w = window.open("about:blank", "_blank");
    if (w) w.opener = null;
  } catch {
    w = null;
  }
  return (url: string) => {
    if (!w) return false;
    w.location.href = url;
    return true;
  };
}

export interface AmazonSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionView | undefined;
  onConnected: () => void;
  onLater: () => void;
  /**
   * Opened by the share sheet (`share=1`): the service worker kept the shared address in the inbox. The sheet reads
   * it once, straight away, and calls onSharedRead so the flag can leave the URL (a reload must not read it again).
   */
  fromShare?: boolean;
  onSharedRead?: () => void;
  /** Where this sign-in began: a share at its end comes back here (setup's Connect step, or Settings › Stores). */
  origin: ShareOrigin;
}

/**
 * Amazon sign-in: three illustrated steps, then the clipboard Continue with a paste fallback. On Android the
 * installed app takes the address from the share sheet instead.
 */
export function AmazonSheet({
  open, onOpenChange, connection, onConnected, onLater, fromShare = false, onSharedRead, origin,
}: AmazonSheetProps) {
  const engine = useEngine();
  const now = useNow(1000);
  const device = useDevice();
  const { installed } = useInstall();
  const android = platform() === "android";
  const [skipNudge, setSkipNudge] = useState(false);
  const [restarted, setRestarted] = useState(false);
  const [begun, setBegun] = useState<{ url: string; expiresAt: number } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [working, setWorking] = useState(false);
  const [paste, setPaste] = useState("");
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  const pasteRef = useRef<HTMLInputElement>(null);

  const pending = connection?.pending?.kind === "amazon" ? connection.pending : null;
  const expiresAt = begun?.expiresAt ?? (restarted ? null : pending?.expiresAt ?? null);
  const stage: "nudge" | "intro" | "return" =
    expiresAt !== null ? "return" : android && !installed && !skipNudge ? "nudge" : "intro";
  const minutesLeft = expiresAt === null ? 0 : Math.ceil((expiresAt - now) / 60_000);
  const timedOut = stage === "return" && minutesLeft <= 0;

  const begin = async () => {
    const go = openTab();
    setProblem(null);
    setBlockedUrl(null);
    try {
      const r = await engine.amazonBegin();
      rememberShareOrigin(origin);
      keepUrl(r.url);
      setBegun(r);
      setRestarted(false);
      if (!go(r.url)) setBlockedUrl(r.url);
    } catch {
      setProblem({ kind: "other", message: "Amazon sign-in didn’t open. Try again in a minute." });
    }
  };
  const reopen = () => {
    const url = readUrl();
    if (!url) return void begin();
    const go = openTab();
    if (!go(url)) setBlockedUrl(url);
  };
  const startAgain = async () => {
    await engine.cancelSignIn("amazon").catch(() => {});
    keepUrl(null);
    setBegun(null);
    setRestarted(true);
    setProblem(null);
    setPaste("");
  };

  const complete = async (text: string) => {
    setWorking(true);
    setProblem(null);
    try {
      const r = await engine.amazonComplete(text.trim());
      if (r.ok) {
        keepUrl(null);
        onConnected();
        return;
      }
      if (r.error === "wrong_url") setProblem({ kind: "wrong" });
      else if (r.error === "expired" || r.error === "timeout") setProblem({ kind: "expired" });
      else setProblem({ kind: "other", message: signInFailure("Amazon", r.error) });
    } catch {
      setProblem({ kind: "other", message: "That didn’t go through. Try again in a minute." });
    } finally {
      setWorking(false);
    }
  };

  const fromClipboard = async () => {
    let text: string | null;
    try {
      text = (await navigator.clipboard?.readText?.()) ?? null;
    } catch {
      text = null;
    }
    if (!text) {
      setProblem({ kind: "clipboard" });
      pasteRef.current?.focus();
      return;
    }
    await complete(text);
  };

  // The installed Android app receives the address from the share sheet: pick it up when we come back.
  const completeRef = useRef(complete);
  useEffect(() => {
    completeRef.current = complete;
  });
  // Both ways in (the share landing and coming back to the installed app) take the shared address through this one
  // reader. It runs one at a time, until the sign-in it starts has answered; and readShareInbox hands an entry to one
  // caller only. So a single-use code is never submitted twice.
  const taking = useRef<Promise<void> | null>(null);
  const takeShared = useCallback((): Promise<void> => {
    taking.current ??= readShareInbox()
      .then((text) => (text ? completeRef.current(text) : undefined))
      .catch(() => {})
      .finally(() => {
        taking.current = null;
      });
    return taking.current;
  }, []);

  // Sent here by the share sheet: read what was shared, once.
  const sharedRead = useRef(false);
  const onSharedReadRef = useRef(onSharedRead);
  useEffect(() => {
    onSharedReadRef.current = onSharedRead;
  });
  useEffect(() => {
    if (!open || !fromShare || sharedRead.current) return;
    sharedRead.current = true;
    onSharedReadRef.current?.();
    void takeShared();
  }, [open, fromShare, takeShared]);
  useEffect(() => {
    if (!open || stage !== "return" || !android || !isStandalone()) return;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      void takeShared();
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [open, stage, android, takeShared]);

  const close = (o: boolean) => {
    if (!o) {
      setProblem(null);
      setSkipNudge(false);
    }
    onOpenChange(o);
  };

  if (stage === "nudge") {
    return <InstallNudgeSheet open={open} onOpenChange={close} onCopyPaste={() => setSkipNudge(true)} />;
  }

  const shareStep = android && installed;
  const intro = (
    <>
      <ol className={styles.xsteps}>
        <li className={styles.xstep}>
          <span className={shared.num}>1</span>
          <div className={styles.xt}>
            <b>Sign in to Amazon</b>
            <p>Opens Amazon’s own page in a new tab. It may text you a one-time code.</p>
          </div>
          <MiniSignIn />
        </li>
        <li className={cx(styles.xstep, styles.key)}>
          <span className={shared.num}>2</span>
          <div className={styles.xt}>
            <b>“Page not found” is expected</b>
            {shareStep ? (
              <p>
                On “Page not found”, tap <b>⋮</b> → <b>Share</b> → <b>Dog-Ear Deals</b>. We take it from there, no copying.
              </p>
            ) : (
              <p>
                It means it worked. Tap the address bar and <b>Copy</b>.
              </p>
            )}
            <span className={styles.okchip}>
              <Check aria-hidden="true" />
              That’s the right page
            </span>
          </div>
          <MiniNotFound />
        </li>
        <li className={styles.xstep}>
          <span className={shared.num}>3</span>
          <div className={styles.xt}>
            <b>{shareStep ? "You’re back here, connected" : "Come back here and tap Continue"}</b>
            <p>{shareStep ? "The app opens on its own once you share." : "We read the address you copied, once."}</p>
          </div>
          <MiniContinue />
        </li>
      </ol>
      <Reassure />
    </>
  );

  const returning = (
    <>
      <div className={styles.track} aria-label="Progress: signed in, copied, now tap Continue">
        <span className={cx(styles.d, styles.dDone)}>
          <Check aria-hidden="true" />
        </span>
        <em>Signed in</em>
        <i />
        <span className={cx(styles.d, styles.dDone)}>
          <Check aria-hidden="true" />
        </span>
        <em>Copied</em>
        <i />
        <span className={cx(styles.d, styles.dCur)}>3</span>
        <em className={styles.emCur}>Continue</em>
      </div>

      {(timedOut || problem?.kind === "expired") && (
        <ErrorCard
          title="That sign-in timed out."
          className={styles.problem}
          actions={
            <>
              <Button size="sm" variant="primary" onClick={() => void startAgain()}>
                Start again
              </Button>
              <Button size="sm" variant="line" onClick={onLater}>
                Do this later
              </Button>
            </>
          }
        >
          <p>Start again; it takes about a minute.</p>
        </ErrorCard>
      )}
      {problem?.kind === "wrong" && (
        <ErrorCard
          title="That’s not the “Page not found” address yet."
          className={styles.problem}
          actions={
            <>
              <Button size="sm" variant="line" onClick={reopen} iconAfter={<ArrowUpRight aria-hidden="true" />}>
                Reopen Amazon
              </Button>
              <Button size="sm" variant="line" onClick={() => pasteRef.current?.focus()}>
                Paste instead
              </Button>
            </>
          }
        >
          <p>Copy that page’s address, then tap Continue again.</p>
        </ErrorCard>
      )}
      {problem?.kind === "other" && (
        <ErrorCard title="Amazon didn’t connect" className={styles.problem}>
          <p>{problem.message}</p>
        </ErrorCard>
      )}

      {!timedOut && problem?.kind !== "expired" && (
        <>
          <Button
            variant="primary"
            size="lg"
            block
            className={styles.big}
            onClick={() => void fromClipboard()}
            disabled={working}
            aria-busy={working || undefined}
          >
            {working ? "Connecting…" : "Continue"}
          </Button>
          <p className={styles.ask}>
            If your {device === "phone" ? "phone" : "browser"} asks, tap <b>Paste</b>. We only look after you tap Continue.
          </p>
          {problem?.kind === "clipboard" && (
            <p className={styles.ferr} role="alert">
              <TriangleAlert aria-hidden="true" />
              We couldn’t read the clipboard. Paste the address below instead.
            </p>
          )}
          <div className={styles.orrow}>
            <i />
            <span>or paste it yourself</span>
            <i />
          </div>
          <form
            className={styles.field}
            onSubmit={(e) => {
              e.preventDefault();
              if (paste.trim()) void complete(paste);
            }}
          >
            <label htmlFor="amazon-paste" className="visually-hidden">
              The “Page not found” address
            </label>
            <input
              id="amazon-paste"
              ref={pasteRef}
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder="Paste the “Page not found” address"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              inputMode="url"
            />
            <Button size="sm" variant="tint" type="submit" disabled={!paste.trim() || working}>
              Use
            </Button>
          </form>
          <p className={styles.timer}>
            <Clock aria-hidden="true" />
            <span className="tnum">
              Sign-in stays open for <b>{minutesLeft} more {minutesLeft === 1 ? "minute" : "minutes"}</b>
            </span>
          </p>
        </>
      )}
      <Reassure />
      <div className={styles.links}>
        <button type="button" onClick={reopen}>
          Reopen Amazon sign-in
          <ArrowUpRight aria-hidden="true" />
        </button>
        <button type="button" onClick={() => void startAgain()}>
          Start again
        </button>
      </div>
    </>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title={stage === "return" ? "Copied the address? Tap Continue" : "Connect Amazon"}
      description={stage === "return" ? "Finish connecting Amazon" : "Audible + Kindle · one sign-in"}
      footer={
        stage === "intro" ? (
          <div className={styles.shacts}>
            <Button variant="primary" size="lg" block className={styles.big} onClick={() => void begin()} iconAfter={<ArrowUpRight aria-hidden="true" />}>
              Open Amazon sign-in
            </Button>
            <Button variant="ghost" block onClick={onLater}>
              Do this later
            </Button>
          </div>
        ) : undefined
      }
    >
      {blockedUrl && (
        <p className={cx(shared.note, styles.blockedNote)}>
          <ArrowUpRight aria-hidden="true" />
          <span>
            Your browser kept the new tab closed.{" "}
            <a href={blockedUrl} target="_blank" rel="noopener noreferrer" className={shared.inlineLink}>
              Open Amazon sign-in
            </a>
          </span>
        </p>
      )}
      {stage === "intro" ? intro : returning}
      {stage === "intro" && problem?.kind === "other" && (
        <ErrorCard title="Amazon didn’t open" className={styles.problem}>
          <p>{problem.message}</p>
        </ErrorCard>
      )}
    </Sheet>
  );
}

function Reassure() {
  return (
    <p className={shared.note}>
      <Smartphone aria-hidden="true" />
      <span>
        Amazon will list a new device, <b>“Audible for iPhone”</b>. That’s us. Disconnecting removes it.
      </span>
    </p>
  );
}

function MiniSignIn() {
  return (
    <div className={styles.mini} aria-hidden="true">
      <div className={styles.murl}>
        <span>amazon.com/ap/signin</span>
      </div>
      <div className={styles.mb}>
        <i className={styles.fld} />
        <i className={styles.fld} />
        <i className={styles.mbtn} />
      </div>
    </div>
  );
}
function MiniNotFound() {
  return (
    <div className={styles.mini} aria-hidden="true">
      <div className={cx(styles.murl, styles.murlHl)}>
        <span>amazon.com/ap/maplanding…</span>
      </div>
      <span className={styles.copyb}>Copy</span>
      <div className={cx(styles.mb, styles.nf)}>
        <b>Page not found</b>
        <i className={styles.ln} />
        <i className={cx(styles.ln, styles.lnS)} />
      </div>
    </div>
  );
}
function MiniContinue() {
  return (
    <div className={styles.mini} aria-hidden="true">
      <div className={cx(styles.mb, styles.app)}>
        <i className={cx(styles.ln, styles.lnS)} />
        <span className={styles.mcta}>Continue</span>
      </div>
    </div>
  );
}

/** Android, not installed: installing lets Amazon hand the user straight back. */
export function InstallNudgeSheet({
  open, onOpenChange, onCopyPaste,
}: { open: boolean; onOpenChange: (o: boolean) => void; onCopyPaste: () => void }) {
  const { install, platform: p } = useInstall();
  const [manual, setManual] = useState(false);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Add to Home screen to sign in to Amazon with one tap"
      description="Installed, Amazon hands you straight back here after you sign in — no copying addresses."
      footer={
        <div className={styles.shacts}>
          <Button
            variant="primary"
            size="lg"
            block
            className={styles.big}
            icon={<Plus aria-hidden="true" />}
            onClick={() => void install().then((r) => r === "manual" && setManual(true))}
          >
            Add to Home screen
          </Button>
          <Button variant="ghost" block onClick={onCopyPaste}>
            Use copy-and-paste instead
          </Button>
          <p className={styles.fine}>No app store, nothing to download.</p>
        </div>
      }
    >
      <div className={styles.hg} aria-hidden="true">
        <div className={styles.hgScr}>
          {Array.from({ length: 8 }, (_, i) => (
            <i key={i} className={cx(i === 6 && styles.hgMe)}>
              {i === 6 && <span className={styles.plus}>+</span>}
            </i>
          ))}
        </div>
        <span className={styles.hgArrow}>→</span>
        <div className={styles.hgAmz}>
          <span>Amazon</span>
          <b>Signed in</b>
          <em>Back here</em>
        </div>
      </div>
      <ol className={styles.n3}>
        <li>
          <i className={cx(styles.n3num, styles.n3first)}>1</i>
          <p>
            Tap <b>Add to Home screen</b> below
          </p>
        </li>
        <li>
          <i className={styles.n3num}>2</i>
          <p>Open dog-ear deals from your home screen</p>
        </li>
        <li>
          <i className={styles.n3num}>3</i>
          <p>Connect Amazon — we pick up where you left off</p>
        </li>
      </ol>
      {manual && (
        <p className={shared.note} role="status">
          <Clipboard aria-hidden="true" />
          <span>{manualInstallSteps(p)}</span>
        </p>
      )}
    </Sheet>
  );
}

