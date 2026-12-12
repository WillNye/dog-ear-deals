/** What the run pill shows. Lane 6 maps the engine's run state onto this. */
export type RunStatus =
  | { kind: "ready" }
  | { kind: "checking"; done: number; total: number }
  | { kind: "next"; in: string }
  | { kind: "paused"; label?: string };

/** The pill's visible text for a status. */
export function runStatusLabel(status: RunStatus): string {
  switch (status.kind) {
    case "ready":
      return "Ready to check";
    case "checking":
      return `Checking… ${status.done} of ${status.total} retailers`;
    case "next":
      return `Next check in ${status.in}`;
    case "paused":
      return status.label ?? "Checks paused";
  }
}
