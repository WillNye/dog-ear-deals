/**
 * The app's Turnstile challenge: single-use tokens for the engine's proxy sessions (engine.init's getTurnstileToken).
 *
 * The widget renders with appearance "interaction-only" into a slot kept out of sight. Most solves need nobody; when one
 * does need the person, Turnstile says so and the shell's TurnstileSheet opens a sheet and lays the slot over the
 * space it keeps for it (the widget's iframe can't move into the sheet: moving an iframe reloads it).
 *
 * Out of sight, the slot is aria-hidden. Laid over the sheet, it is not, and it is marked so the sheet's modal doesn't
 * hide it from screen readers either (Radix keeps [data-radix-aria-hidden-exclude]); the sheet claims it with
 * aria-owns, so it is read as part of the sheet.
 */
import { useSyncExternalStore } from "react";
import { TurnstileTokens } from "./turnstile";

const HIDDEN = "position:fixed;left:-10000px;top:0;width:300px;height:65px;opacity:0;pointer-events:none";
/** The slot's id, for the sheet's aria-owns. */
export const CHALLENGE_SLOT_ID = "turnstile-challenge";

export interface ChallengeRect {
  left: number;
  top: number;
  width: number;
}

export class TurnstileChallenge {
  private tokens: TurnstileTokens | null = null;
  private slot: HTMLElement | null = null;
  private needed = false;
  private listeners = new Set<() => void>();

  constructor(private readonly sitekey: () => string) {}

  /** A fresh single-use token. Rejects without a site key, and when the script can't load (the next call retries). */
  getToken = async (): Promise<string> => {
    const key = this.sitekey();
    if (!key) throw new Error("turnstile_not_configured");
    if (!this.slot) {
      this.slot = document.createElement("div");
      this.slot.id = CHALLENGE_SLOT_ID;
      this.slot.dataset.turnstile = "";
      this.slot.setAttribute("data-radix-aria-hidden-exclude", "");
      this.slot.setAttribute("aria-hidden", "true");
      this.slot.style.cssText = HIDDEN;
      document.body.appendChild(this.slot);
    }
    this.tokens ??= new TurnstileTokens(key, () => {}, {
      appearance: "interaction-only",
      onInteractive: (needed) => this.setNeeded(needed),
    });
    await this.tokens.mount(this.slot);
    return this.tokens.getToken();
  };

  /** True while the challenge needs the person. */
  get interactive(): boolean {
    return this.needed;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Lays the widget over `rect` (the space the sheet keeps for it), or hides it again with null. */
  place(rect: ChallengeRect | null): void {
    if (!this.slot) return;
    this.slot.style.cssText = rect
      ? `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;z-index:1000;pointer-events:auto`
      : HIDDEN;
    if (rect) this.slot.removeAttribute("aria-hidden");
    else if (!this.slot.hasAttribute("aria-hidden")) this.slot.setAttribute("aria-hidden", "true");
  }

  /** True for the widget's slot and anything in it (its iframe). */
  holds(node: Node | null): boolean {
    return !!node && !!this.slot?.contains(node);
  }

  /** The person closed the sheet: the token being waited for fails, and the next request starts afresh. */
  dismiss(): void {
    this.tokens?.cancel();
    this.setNeeded(false);
  }

  private setNeeded(needed: boolean): void {
    if (this.needed === needed) return;
    this.needed = needed;
    if (!needed) this.place(null);
    this.listeners.forEach((l) => l());
  }
}

function envSitekey(): string {
  const raw: unknown = import.meta.env.VITE_TURNSTILE_SITEKEY;
  return typeof raw === "string" ? raw.trim() : "";
}

/** The app's one challenge (VITE_TURNSTILE_SITEKEY). */
export const challenge = new TurnstileChallenge(envSitekey);

/** engine.init's getTurnstileToken. */
export const getTurnstileToken = (): Promise<string> => challenge.getToken();

/** True while `host`'s challenge needs the person. */
export function useChallengeNeeded(host: TurnstileChallenge = challenge): boolean {
  return useSyncExternalStore(host.subscribe, () => host.interactive);
}
