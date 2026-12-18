import { ArrowUpRight, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ConnectionView } from "../../../engine/api";
import { Button, ErrorCard, LinkButton, Sheet, Skeleton, useNow } from "../../components";
import { useEngine } from "../../engine/provider";
import { useEngineEvents } from "../../engine/events";
import styles from "./Connect.module.css";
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

/**
 * Kobo pairs through a sign-in link that carries its code: one button opens Kobo in a new tab, and the sheet notices
 * as soon as the person has signed in there. The link lasts 10 minutes.
 */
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
  const now = useNow(1000);
  const [opened, setOpened] = useState(false);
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
      if (r.ok) {
        setOpened(false);
        setState({ kind: "code", code: { code: r.code, activationUrl: r.activationUrl, expiresAt: r.expiresAt } });
      }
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

  if (state.kind === "loading") return <Skeleton variant="block" height={96} label="Getting Kobo ready" />;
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
        title="That sign-in link expired before Kobo heard back."
        className={styles.problem}
        actions={
          <>
            <Button size="sm" variant="primary" icon={<RotateCw aria-hidden="true" />} onClick={() => void begin()}>
              Get a new link
            </Button>
            <Button size="sm" variant="line" onClick={() => void later()}>
              Do this later
            </Button>
          </>
        }
      >
        <p>Links last 10 minutes.</p>
      </ErrorCard>
    );
  }

  const { activationUrl } = state.code;
  return (
    <>
      <p className={styles.kintro}>
        Sign in to your Kobo account in the tab that opens. You’ll come straight back here, connected.
      </p>
      <div className={styles.shacts}>
        <LinkButton
          href={activationUrl}
          target="_blank"
          rel="noopener noreferrer"
          variant="primary"
          size="lg"
          block
          className={styles.big}
          iconAfter={<ArrowUpRight aria-hidden="true" />}
          onClick={() => setOpened(true)}
        >
          Sign in to Kobo
        </LinkButton>
        {opened && (
          <div className={styles.wait} role="status">
            <span className={styles.live} aria-hidden="true" />
            <div>
              <b>Waiting for Kobo…</b>
              <span>We’ll connect as soon as you’ve signed in.</span>
            </div>
          </div>
        )}
        <Button variant="ghost" onClick={() => void later()}>
          Do this later
        </Button>
      </div>
    </>
  );
}
