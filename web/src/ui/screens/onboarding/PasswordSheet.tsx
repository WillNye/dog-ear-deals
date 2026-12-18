import { ArrowUpRight, Eye, EyeOff, Info, Lock, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { Button, ErrorCard, Sheet, cx } from "../../components";
import { useEngine } from "../../engine/provider";
import styles from "./Connect.module.css";
import { useDevice } from "./hooks";
import shared from "./Onboarding.module.css";

const TEXT = {
  librofm: {
    name: "Libro.fm",
    sub: "Audiobooks · about 30 seconds",
    reset: "https://libro.fm/login",
  },
  chirp: {
    name: "Chirp",
    sub: "Audiobooks · optional",
    reset: "https://www.chirpbooks.com/users/password/new",
  },
} as const;

export interface PasswordSheetProps {
  provider: "librofm" | "chirp";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: () => void;
  onLater: () => void;
  /** Chirp: mention that signing in brings in its wishlist (a connected store's wishlist is always synced). */
  chirpWishlist?: boolean;
}

/** Email and password for Libro.fm or Chirp, with the trust copy right under the password. */
export function PasswordSheet({ provider, open, onOpenChange, onConnected, onLater, chirpWishlist }: PasswordSheetProps) {
  const engine = useEngine();
  const t = TEXT[provider];
  const device = useDevice();
  const emailId = useId();
  const pwId = useId();
  const errId = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [working, setWorking] = useState(false);
  const [badCreds, setBadCreds] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Never keep a typed password once the sheet closes, however it closes (X, back, "Do this later").
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) {
      setPassword("");
      setBadCreds(null);
      setFailure(null);
    }
  }

  const submit = async () => {
    if (working) return;
    setWorking(true);
    setBadCreds(null);
    setFailure(null);
    try {
      const r =
        provider === "librofm"
          ? await engine.signInLibro({ username: email.trim(), password })
          : await engine.signInChirp({ email: email.trim(), password });
      if (r.ok) {
        setPassword("");
        onConnected();
      } else if (r.error === "bad_credentials") setBadCreds(`${t.name} didn’t recognise that email and password.`);
      else setFailure(signInFailure(t.name, r.error));
    } catch {
      setFailure(`${t.name} didn’t answer. Try again in a minute.`);
    } finally {
      setWorking(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) setPassword("");
        onOpenChange(o);
      }}
      title={`Sign in to ${t.name}`}
      description={t.sub}
      footer={
        <div className={styles.shacts}>
          <Button
            variant="primary"
            size="lg"
            block
            className={styles.big}
            type="submit"
            form={`${pwId}-form`}
            disabled={working || !email.trim() || !password}
            aria-busy={working || undefined}
          >
            {working ? "Signing in…" : `Sign in to ${t.name}`}
          </Button>
          <Button
            variant="ghost"
            block
            onClick={() => {
              setPassword("");
              onLater();
            }}
          >
            {provider === "chirp" ? "Use Chirp without signing in" : "Do this later"}
          </Button>
          <p className={styles.fine}>
            Forgot it?{" "}
            <a href={t.reset} target="_blank" rel="noopener noreferrer">
              Reset on {t.name}
              <ArrowUpRight aria-hidden="true" />
            </a>
          </p>
        </div>
      }
    >
      {provider === "chirp" && (
        <p className={cx(shared.note, styles.first)}>
          <Info aria-hidden="true" />
          <span>
            Optional. Without a sign-in we still check Chirp prices, but we can’t see what you already own on Chirp.
            {chirpWishlist && " Sign in to bring in your Chirp wishlist (only books on sale right now)."}
          </span>
        </p>
      )}
      <form
        id={`${pwId}-form`}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className={styles.flab} htmlFor={emailId}>
          Email
        </label>
        <input
          id={emailId}
          className={styles.input}
          type="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="off"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <label className={styles.flab} htmlFor={pwId}>
          Password
        </label>
        <div className={styles.pwWrap}>
          <input
            id={pwId}
            className={cx(styles.input, badCreds && styles.bad)}
            type={show ? "text" : "password"}
            autoComplete="current-password"
            value={password}
            aria-invalid={badCreds ? true : undefined}
            aria-describedby={badCreds ? errId : undefined}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="button"
            className={styles.eye}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            onClick={() => setShow((v) => !v)}
          >
            {show ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </button>
        </div>
        {badCreds && (
          <p className={styles.ferr} id={errId} role="alert">
            <TriangleAlert aria-hidden="true" />
            {badCreds}
          </p>
        )}
      </form>
      <div className={cx(shared.trust, styles.reassure)}>
        <span className={shared.lk} aria-hidden="true">
          <Lock />
        </span>
        <p className={shared.trustText}>
          <b>Sent once to sign you in. We never keep your password.</b>
          <span>
            It passes through our relay to {t.name} and isn’t stored or logged. Only the sign-in stays, on this {device}.
          </span>
        </p>
      </div>
      {failure && (
        <ErrorCard title={`${t.name} didn’t connect`} className={styles.problem}>
          <p>{failure}</p>
        </ErrorCard>
      )}
    </Sheet>
  );
}

/** UI-owned copy for a failed sign-in; the engine's own message is never shown. */
export function signInFailure(name: string, error: string): string {
  switch (error) {
    case "unavailable":
      return `${name} isn’t answering right now. Try again in a few minutes.`;
    case "timeout":
      return `${name} took too long to answer. Try again.`;
    case "disabled":
      return "Sign-in is paused for now. Try again later.";
    case "verification_failed":
      return "The quick browser check didn’t finish. Try again, and if a content blocker is on, let the check through.";
    case "expired":
      return "That sign-in timed out. Start again; it takes about a minute.";
    default:
      return `${name} didn’t connect. Try again in a minute.`;
  }
}
