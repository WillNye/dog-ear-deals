import { useLayoutEffect, useRef } from "react";
import { Sheet } from "../components/Sheet/Sheet";
import { challenge as appChallenge, useChallengeNeeded, type TurnstileChallenge } from "../engine/challenge";

/**
 * Opens when the Turnstile challenge needs the person (most solves don't), and lays the widget over the space kept for
 * it in the sheet. Closing the sheet gives up on that token; the next request asks again.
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
    return () => {
      cancelAnimationFrame(frame);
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
      <div ref={spot} data-testid="turnstile-spot" style={{ minHeight: 72, display: "flex", justifyContent: "center" }} />
    </Sheet>
  );
}
