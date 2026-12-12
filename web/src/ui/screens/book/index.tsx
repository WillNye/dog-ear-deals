import { useParams } from "react-router-dom";
import { StubScreen } from "../StubScreen";

export interface BookScreenProps {
  /**
   * sheet = opened from a list (rendered inside the Lane 0 Sheet over the list; no page chrome);
   * page = direct load of /book/:key (rendered full page in the app shell).
   */
  presentation: "sheet" | "page";
}

/** Mounted at /book/:key, as a sheet over the list or as a page. Lane 4 replaces this stub. */
export function BookScreen({ presentation }: BookScreenProps) {
  const { key } = useParams();
  if (presentation === "sheet") {
    return (
      <>
        <h2 style={{ font: "800 23px/1.08 var(--disp)", letterSpacing: "-0.03em" }}>Book details</h2>
        <p style={{ color: "var(--muted)", marginTop: 8 }}>{key ? `Book ${key}` : null}</p>
      </>
    );
  }
  return <StubScreen title="Book details" note={key ? `Book ${key}` : undefined} />;
}
