import { useParams } from "react-router-dom";
import { StubScreen } from "../StubScreen";

/** Mounted at /book/:key. Lane 4 replaces this stub. */
export function BookScreen() {
  const { key } = useParams();
  return <StubScreen title="Book details" note={key ? `Book ${key}` : undefined} />;
}
