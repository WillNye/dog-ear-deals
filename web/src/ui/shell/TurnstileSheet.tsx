import { useLayoutEffect, useRef } from "react";
import { Sheet } from "../components/Sheet/Sheet";
import { CHALLENGE_SLOT_ID, challenge as appChallenge, useChallengeNeeded, type TurnstileChallenge } from "../engine/challenge";

/**
 * Opens when the Turnstile challenge needs the person (most solves don't), and lays the widget over the space kept for
 * it in the sheet. Closing the sheet gives up on that token; the next request asks again.
 *
 * The widget sits outside the sheet's DOM, so the sheet's focus trap and outside-focus dismissal would pull focus back
 * from it (or close the sheet): while the sheet is open, focus moving into or out of the widget is kept from them.
 */
export function TurnstileSheet({ challenge = appChallenge }: { challenge?: TurnstileChallenge }) {
  const needed = useChallengeNeeded(challenge);
  const spot = useRef<HTMLDivElement>(null);

  // The sheet slides in and can resize: follow the spot every frame while it is open.
  useLayoutEffect(() => {
    if (!needed) return;
    let frame = 0;
    const follow = () => {
      const r = spot.current?.getBoundingClientRect();
      challenge.place(r ? { left: r.left, top: r.top, width: r.width } : null);
      frame = requestAnimationFrame(follow);
    };
    follow();
    // Capture on window runs before the sheet's own listeners on document.
    const guard = (e: FocusEvent) => {
      const node = e.type === "focusin" ? e.target : e.relatedTarget;
      if (node instanceof Node && challenge.holds(node)) e.stopImmediatePropagation();
    };
    window.addEventListener("focusin", guard, true);
    window.addEventListener("focusout", guard, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("focusin", guard, true);
      window.removeEventListener("focusout", guard, true);
      challenge.place(null);
    };
  }, [needed, challenge]);

  return (
    <Sheet
      open={needed}
      onOpenChange={(open) => !open && challenge.dismiss()}
      title="One quick check"
      description="Cloudflare asks this now and then, so the stores keep answering our price checks."
    >
      <div
        ref={spot}
        aria-owns={CHALLENGE_SLOT_ID}
        data-testid="turnstile-spot"
        style={{ minHeight: 72, display: "flex", justifyContent: "center" }}
      />
    </Sheet>
  );
}
