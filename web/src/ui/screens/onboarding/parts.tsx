import { ArrowRight, BookOpen, Headphones, Library, Lock } from "lucide-react";
import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { ProviderCode } from "../../../engine/api";
import { Button, Sheet, cx } from "../../components";
import type { StoreId } from "./flow";
import { useDevice } from "./hooks";
import styles from "./Onboarding.module.css";

/** The folded primary call to action. `arrow` adds the trailing →. */
export function Cta({
  children, arrow, busy, icon, className, ...rest
}: { children: ReactNode; arrow?: boolean; busy?: boolean; icon?: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Button
      variant="primary"
      size="lg"
      className={cx(styles.cta, className)}
      icon={icon}
      iconAfter={arrow ? <ArrowRight aria-hidden="true" /> : undefined}
      aria-busy={busy || undefined}
      {...rest}
    >
      {children}
    </Button>
  );
}

/** A visibly disabled CTA that says what is missing ("Answer 3 questions to continue"). */
export function BlockedCta({ children }: { children: ReactNode }) {
  return (
    <button type="button" className={styles.ctaDisabled} aria-disabled="true">
      {children}
    </button>
  );
}

export function LinkAction({ children, ...rest }: { children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={styles.linkbtn} {...rest}>
      {children}
    </button>
  );
}

/** "Your sign-ins stay on this phone…" with a "How this works" sheet. Sits right where sign-ins are asked for. */
export function TrustStrip({ short }: { short?: boolean }) {
  const [open, setOpen] = useState(false);
  const device = useDevice();
  return (
    <div className={styles.trust}>
      <span className={styles.lk} aria-hidden="true">
        <Lock />
      </span>
      <p>
        {short
          ? `Your sign-ins stay on this ${device}. They pass through our relay to the store and are never stored or logged. `
          : `Your sign-ins stay on this ${device}. When we check prices they pass through our relay to the store, and they’re never stored or logged. `}
        <button type="button" className={styles.inlineLink} onClick={() => setOpen(true)}>
          How this works
        </button>
      </p>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="How sign-ins work"
        description={`Short version: your sign-ins live on this ${device}, and nothing about them is kept anywhere else.`}
        footer={
          <Button variant="primary" size="lg" block onClick={() => setOpen(false)}>
            Got it
          </Button>
        }
      >
        <ol className={styles.howList}>
          <li>
            <span className={styles.num}>1</span>
            <p>
              <b>You sign in once per store.</b> The sign-in is kept on this {device}, in this browser. We have no
              account system and no copy of it.
            </p>
          </li>
          <li>
            <span className={styles.num}>2</span>
            <p>
              <b>Checks pass through our relay.</b> Stores block requests made straight from a web page, so each price
              check goes through a small relay on its way to the store. The relay never stores or logs what passes
              through it.
            </p>
          </li>
          <li>
            <span className={styles.num}>3</span>
            <p>
              <b>Disconnecting deletes it.</b> Disconnect a store in Settings and its sign-in is removed from this
              phone. Amazon also drops the device it listed for us.
            </p>
          </li>
        </ol>
      </Sheet>
    </div>
  );
}

/** Icon tile for a store or a sign-in: butter for audiobooks, mint for ebooks, split for both. */
export function StoreTile({ kind, large }: { kind: StoreId | ProviderCode; large?: boolean }) {
  const both = kind === "amazon" || kind === "kobo";
  const ebook = kind === "kindle";
  return (
    <span
      className={cx(styles.tile, large && styles.tileLg, both ? styles.tileBoth : ebook ? styles.tileEb : styles.tileAu)}
      aria-hidden="true"
    >
      {both ? <Library /> : ebook ? <BookOpen /> : <Headphones />}
    </span>
  );
}
