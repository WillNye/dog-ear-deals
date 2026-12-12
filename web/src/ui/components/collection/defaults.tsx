import { RefreshCw } from "lucide-react";
import { Button } from "../Button/Button";
import { EmptyState } from "../EmptyState/EmptyState";
import { ErrorCard } from "../ErrorCard/ErrorCard";
import { Skeleton } from "../Skeleton/Skeleton";

export function DefaultLoading() {
  return <Skeleton count={4} label="Loading books" />;
}

export function DefaultEmpty() {
  return <EmptyState title="Nothing here yet.">No books match right now.</EmptyState>;
}

export function DefaultError({ retry }: { retry: () => void }) {
  return (
    <ErrorCard
      title="We couldn't load these books."
      actions={
        <Button variant="primary" size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={retry}>
          Try again
        </Button>
      }
    >
      Your books are safe. Try again in a moment.
    </ErrorCard>
  );
}
