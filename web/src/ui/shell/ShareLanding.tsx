import { useEffect, useState } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useEngine } from "../engine/provider";
import { readShareOrigin, type ShareOrigin } from "../engine/shareInbox";

const PROVIDERS = new Set(["amazon", "kobo", "librofm", "chirp"]);

/**
 * /connect/:provider: where the Android share target lands (the service worker can't know where the sign-in began).
 * It sends the share on to where the sign-in began: setup's Connect step, or Settings › Stores. Without a remembered
 * start, a finished setup goes to Settings and anything else to setup (including "deferred", the old "Set up later",
 * which now resumes setup like any unfinished one). It changes nothing itself: only setup ever writes the setup status.
 */
export function ShareLanding() {
  const engine = useEngine();
  const { provider = "" } = useParams();
  const [params] = useSearchParams();
  const [origin, setOrigin] = useState<ShareOrigin | null>(() => readShareOrigin());

  useEffect(() => {
    if (origin) return;
    let live = true;
    engine.getSettings().then(
      (s) => live && setOrigin(s.onboarding.status === "finished" ? "settings" : "setup"),
      () => live && setOrigin("settings"),
    );
    return () => {
      live = false;
    };
  }, [engine, origin]);

  if (!PROVIDERS.has(provider)) return <Navigate to="/" replace />;
  if (!origin) return null;
  const search = new URLSearchParams({ connect: provider });
  if (params.get("share") === "1") search.set("share", "1");
  const to = origin === "settings" ? `/settings/stores?${search}` : `/setup/connect?${search}`;
  return <Navigate to={to} replace />;
}
