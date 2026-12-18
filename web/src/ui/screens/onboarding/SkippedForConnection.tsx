import { Info } from "lucide-react";
import { Link } from "react-router-dom";
import type { JobSnapshot, RetailerReadiness } from "../../../engine/api";
import { connectPath, skippedForConnection } from "../../engine/checks";
import styles from "./Check.module.css";

/**
 * "Kobo isn’t connected, so we skipped it." for the stores this check skipped because they need a connection. With
 * `connect`, a Connect link goes straight to that store's sign-in.
 */
export function SkippedForConnection({ job, needs, connect = false }: { job: JobSnapshot; needs: readonly RetailerReadiness[]; connect?: boolean }) {
  const skipped = new Set(job.retailers.filter((r) => r.phase === "skipped").map((r) => r.retailer));
  const said = skippedForConnection(needs.filter((r) => skipped.has(r.retailer)));
  if (!said) return null;
  return (
    <p className={styles.soft}>
      <Info aria-hidden="true" />
      <span>
        {said.message}
        {connect && (
          <>
            {" "}
            <Link to={connectPath(said.providers)}>{said.action}</Link>
          </>
        )}
      </span>
    </p>
  );
}
