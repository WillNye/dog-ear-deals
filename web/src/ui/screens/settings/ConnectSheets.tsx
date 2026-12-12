import { PROVIDER_LABEL } from "../../../core";
import type { ConnectionView, ProviderCode } from "../../../engine/api";
import { useToast } from "../../components";
import { useEngine } from "../../engine/provider";
import { AmazonSheet } from "../onboarding/AmazonSheet";
import { KoboSheet } from "../onboarding/KoboSheet";
import { PasswordSheet } from "../onboarding/PasswordSheet";

/**
 * The sign-in sheets, shared with setup (screens/onboarding): Amazon's three steps with the clipboard Continue and
 * the paste fallback, the Libro.fm and Chirp forms, and Kobo's code. Settings only opens them and says when one
 * connects. Closing a sheet never untracks the store.
 */
export function ConnectSheet({ provider, connection, chirpWishlist, onClose, fromShare = false, onSharedRead }: {
  provider: ProviderCode | null;
  connection: ConnectionView | undefined;
  /** Chirp's wishlist is one of the reader's lists (picked in setup): the Chirp sheet says only on-sale books come in. */
  chirpWishlist: boolean;
  onClose: () => void;
  /** Opened by the Android share sheet: Amazon's sheet reads the shared address once (see AmazonSheet). */
  fromShare?: boolean;
  onSharedRead?: () => void;
}) {
  const toast = useToast();
  const engine = useEngine();
  const connected = (p: ProviderCode) => {
    toast.show({ message: `${PROVIDER_LABEL[p]} connected` });
    onClose();
  };
  const close = (o: boolean) => {
    if (o) return;
    // A Kobo code keeps polling until it's cancelled; closing the sheet stops it. Amazon's pending sign-in stays
    // (15 minutes), so reopening finishes it.
    if (provider === "kobo") void engine.cancelSignIn("kobo").catch(() => {});
    onClose();
  };
  return (
    <>
      <AmazonSheet
        open={provider === "amazon"}
        onOpenChange={close}
        connection={provider === "amazon" ? connection : undefined}
        onConnected={() => connected("amazon")}
        onLater={onClose}
        fromShare={fromShare}
        onSharedRead={onSharedRead}
        origin="settings"
      />
      <PasswordSheet
        provider="librofm"
        open={provider === "librofm"}
        onOpenChange={close}
        onConnected={() => connected("librofm")}
        onLater={onClose}
      />
      <PasswordSheet
        provider="chirp"
        open={provider === "chirp"}
        onOpenChange={close}
        onConnected={() => connected("chirp")}
        onLater={onClose}
        chirpWishlist={chirpWishlist}
      />
      <KoboSheet
        open={provider === "kobo"}
        onOpenChange={close}
        connection={provider === "kobo" ? connection : undefined}
        onConnected={() => connected("kobo")}
        onLater={onClose}
      />
    </>
  );
}
