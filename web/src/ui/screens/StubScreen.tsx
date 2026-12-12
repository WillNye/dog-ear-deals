import { PageHeader } from "../shell/PageHeader";

/** Placeholder used by the Lane 0 stubs. Lanes replace their index.tsx and stop using this. */
export function StubScreen({ title, note }: { title: string; note?: string }) {
  return (
    <>
      <PageHeader title={title} />
      <p style={{ color: "var(--muted)", font: "500 15px/1.45 var(--ui)" }}>{note ?? "This screen is on its way."}</p>
    </>
  );
}
