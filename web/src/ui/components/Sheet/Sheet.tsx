import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../Button/Button";
import { cx } from "../cx";
import styles from "./Sheet.module.css";

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Always required: it names the dialog. Use hideTitle when the body carries its own visible heading. */
  title: ReactNode;
  hideTitle?: boolean;
  description?: ReactNode;
  /** Optional element that opens the sheet (rendered via Radix Trigger asChild). */
  trigger?: ReactNode;
  /** Sticky action row at the bottom. */
  footer?: ReactNode;
  /** md = 560px dialog on desktop; wide = 760px. */
  width?: "md" | "wide";
  /** Extra element rendered before the scroll area, inside the sheet (e.g. a header block with a cover). */
  header?: ReactNode;
  className?: string;
  children?: ReactNode;
}

/**
 * Bottom sheet on phone, centred dialog on desktop (Radix Dialog: focus trap, Esc to close, scroll lock).
 * Inside, a Perforation picks up the scrim colour for its notches automatically.
 */
export function Sheet({
  open,
  onOpenChange,
  title,
  hideTitle,
  description,
  trigger,
  footer,
  width = "md",
  header,
  className,
  children,
}: SheetProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <div className={cx(styles.position, width === "wide" && styles.wide)}>
          <Dialog.Content
            className={cx(styles.content, className)}
            {...(description ? {} : { "aria-describedby": undefined })}
          >
            <div className={styles.grab} aria-hidden="true" />
            <div className={styles.header}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Dialog.Title className={cx(styles.title, hideTitle && "visually-hidden")}>{title}</Dialog.Title>
                {description && <Dialog.Description className={styles.description}>{description}</Dialog.Description>}
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" size="sm" iconOnly aria-label="Close" className={styles.close} icon={<X aria-hidden="true" />} />
              </Dialog.Close>
            </div>
            {header}
            <div className={styles.body}>{children}</div>
            {footer && <div className={styles.footer}>{footer}</div>}
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
