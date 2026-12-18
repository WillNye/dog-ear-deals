import { useNavigate } from "react-router-dom";
import { Sheet } from "../components/Sheet/Sheet";
import { BookScreen } from "../screens/book";

/**
 * /book/:key opened from inside the app: book details in a Sheet over the screen it came from (bottom sheet on
 * phone, wide centred dialog on desktop). Closing goes back one history entry, which reveals the untouched screen.
 * Lane 4 owns the content (screens/book); Lane 0 owns this container.
 */
export function BookSheet() {
  const navigate = useNavigate();
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) navigate(-1);
      }}
      title="Book details"
      hideTitle
      width="wide"
    >
      <BookScreen presentation="sheet" />
    </Sheet>
  );
}
