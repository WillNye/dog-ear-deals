import { ArrowUpRight, Clock, Copy, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { KOBO_POLL_TIMEOUT_MS } from "../../../core";
import type { ConnectionView } from "../../../engine/api";
import { Button, ErrorCard, LinkButton, ProgressBar, Sheet, Skeleton, useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { useEngineEvents } from "../../engine/events";
import styles from "./Connect.module.css";
import { formatClock } from "./format";
import { useNow } from "./hooks";
import { signInFailure } from "./PasswordSheet";

type Code = { code: string; activationUrl: string; expiresAt: number };
type State =
  | { kind: "loading" }
  | { kind: "code"; code: Code }
  | { kind: "expired" }
  | { kind: "unavailable"; error: string; message: string };

export interface KoboSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ConnectionView | undefined;
  onConnected: () => void;
  onLater: () => void;
}

/** Kobo pairs by code: show it big, count down its 10 minutes, and notice as soon as it's entered. */
export function KoboSheet(props: KoboSheetProps) {
  // Mount the body only while open, so each opening starts fresh (and reuses a code that is still valid).
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Connect Kobo" description="eBooks + audiobooks · one sign-in">
      {props.open && <KoboBody {...props} />}
    </Sheet>
  );
}

function KoboBody({ connection, onConnected, onLater }: KoboSheetProps) {
  const engine = useEngine();
  const toast = useToast();
  const now = useNow(1000);
  const pending = connection?.pending?.kind === "kobo" ? connection.pending : null;
  const [state, setState] = useState<State>(() =>
    pending && pending.expiresAt > Date.now()
      ? { kind: "code", code: { code: pending.code, activationUrl: pending.activationUrl, expiresAt: pending.expiresAt } }
      : { kind: "loading" },
  );

  const begin = async () => {
    setState({ kind: "loading" });
    try {
      const r = await engine.koboBegin();
      if (r.ok) setState({ kind: "code", code: { code: r.code, activationUrl: r.activationUrl, expiresAt: r.expiresAt } });
      else setState({ kind: "unavailable", error: r.error, message: r.message });
    } catch {
      setState({ kind: "unavailable", error: "unavailable", message: "" });
    }
  };
  const beginRef = useRef(begin);
  useEffect(() => {
    beginRef.current = begin;
  });
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current || state.kind !== "loading") return;
    startedRef.current = true;
    void beginRef.current();
  }, [state.kind]);

  useEngineEvents((e) => {
    if (e.type !== "signin" || e.provider !== "kobo") return;
    if (e.state === "connected") onConnected();
    if (e.state === "expired") setState({ kind: "expired" });
  });

  const later = async () => {
    await engine.cancelSignIn("kobo").catch(() => {});
    onLater();
  };

  if (state.kind === "loading") return <Skeleton variant="block" height={150} label="Getting a code" />;
  if (state.kind === "unavailable") {
    return (
      <ErrorCard
        title={state.error === "unavailable" ? "Kobo isn’t answering right now." : "Kobo didn’t connect"}
        className={styles.problem}
        actions={
          <Button size="sm" variant="line" onClick={() => void later()}>
            Do this later
          </Button>
        }
      >
        <p>{state.error === "unavailable" ? "Try later from Settings." : signInFailure("Kobo", state.error)}</p>
      </ErrorCard>
    );
  }

  const left = state.kind === "code" ? state.code.expiresAt - now : 0;
  if (state.kind === "expired" || left <= 0) {
    return (
      <ErrorCard
        title="That code expired before Kobo heard back."
        className={styles.problem}
        actions={
          <>
            <Button size="sm" variant="primary" icon={<RotateCw aria-hidden="true" />} onClick={() => void begin()}>
              Get a new code
            </Button>
            <Button size="sm" variant="line" onClick={() => void later()}>
              Do this later
            </Button>
          </>
        }
      >
        <p>Codes last 10 minutes.</p>
      </ErrorCard>
    );
  }

  const { code, activationUrl } = state.code;
  const host = activationUrl.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const chars = code.split("");
  const half = Math.ceil(chars.length / 2);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast.show({ message: "Code copied" });
    } catch {
      toast.show({ message: `Your code is ${code}`, tone: "warn" });
    }
  };

  return (
    <>
      <ol className={styles.klist}>
        <li>
          <span className={styles.knum} aria-hidden="true">1</span>
          <span>
            Open <b>{host}</b> and sign in.
          </span>
        </li>
        <li>
          <span className={styles.knum} aria-hidden="true">2</span>
          <span>Enter this code there.</span>
        </li>
      </ol>
      <div className={styles.codebox}>
        <span className="visually-hidden">Your code: {chars.join(" ")}</span>
        <div className={styles.code} aria-hidden="true">
          {chars.slice(0, half).map((c, i) => (
            <b key={`a${i}`}>{c}</b>
          ))}
          <span className={styles.gap} />
          {chars.slice(half).map((c, i) => (
            <b key={`b${i}`}>{c}</b>
          ))}
        </div>
        <div className={styles.crow}>
          <Button size="sm" variant="line" icon={<Copy aria-hidden="true" />} onClick={() => void copy()}>
            Copy code
          </Button>
          <span className={styles.exp}>
            <Clock aria-hidden="true" />
            <span className="tnum">
              Expires in <b>{formatClock(left)}</b>
            </span>
          </span>
        </div>
        <ProgressBar
          className={styles.cbar}
          label="Time left on this code"
          value={left / KOBO_POLL_TIMEOUT_MS}
          valueText={`${Math.ceil(left / 60_000)} minutes left`}
        />
      </div>
      <div className={styles.wait} role="status">
        <span className={styles.live} aria-hidden="true" />
        <div>
          <b>Waiting for Kobo…</b>
          <span>We’ll notice as soon as you enter the code.</span>
        </div>
      </div>
      <div className={styles.shacts}>
        <LinkButton href={activationUrl} variant="primary" size="lg" block className={styles.big} iconAfter={<ArrowUpRight aria-hidden="true" />}>
          Open {host}
        </LinkButton>
        <div className={styles.two}>
          <Button icon={<RotateCw aria-hidden="true" />} onClick={() => void begin()}>
            Get a new code
          </Button>
          <Button variant="ghost" onClick={() => void later()}>
            Do this later
          </Button>
        </div>
      </div>
    </>
  );
}
