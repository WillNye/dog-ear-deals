import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "../Button/Button";
import { cx } from "../cx";
import { TOAST_VIEWPORT_ATTR } from "../Toast/toastContext";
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
  /** Extra class for the scrolling body. */
  bodyClassName?: string;
  children?: ReactNode;
}

/**
 * Bottom sheet on phone, centred dialog on desktop (Radix Dialog: focus trap, Esc to close, scroll lock).
 * Inside, a Perforation picks up the scrim colour for its notches automatically.
 *
 * Closing returns focus to whatever opened the sheet: the trigger when there is one, otherwise the element that had
 * focus when it opened (a route sheet, or a button that sets `open`), if it is still on the page and nothing else
 * has taken focus. With a hidden title and no description, the close button floats in the corner instead of taking a
 * row of its own above the body.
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
  bodyClassName,
  children,
}: SheetProps) {
  // Before Radix moves focus into the sheet (its focus scope does that in an effect, after layout effects).
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, [open]);
  const content = useRef<HTMLDivElement>(null);
  const floatClose = hideTitle && !description;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <div className={cx(styles.position, width === "wide" && styles.wide)}>
          <Dialog.Content
            ref={content}
            className={cx(styles.content, className)}
            {...(description ? {} : { "aria-describedby": undefined })}
            onCloseAutoFocus={(e) => {
              if (trigger) return; // Radix returns focus to the trigger.
              e.preventDefault();
              const back = opener.current;
              const active = document.activeElement;
              const free = !active || active === document.body || !!content.current?.contains(active);
              if (back?.isConnected && free) back.focus();
            }}
            onPointerDownOutside={(e) => {
              // A toast's action (Undo) can be used while a sheet is open without closing it.
              const target = e.detail.originalEvent.target;
              if (target instanceof Element && target.closest(`[${TOAST_VIEWPORT_ATTR}]`)) e.preventDefault();
            }}
          >
            <div className={styles.grab} aria-hidden="true" />
            <div className={cx(styles.header, floatClose && styles.headerFloat)}>
              <div className={styles.heading}>
                <Dialog.Title className={cx(styles.title, hideTitle && "visually-hidden")}>{title}</Dialog.Title>
                {description && <Dialog.Description className={styles.description}>{description}</Dialog.Description>}
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" size="sm" iconOnly aria-label="Close" className={styles.close} icon={<X aria-hidden="true" />} />
              </Dialog.Close>
            </div>
            {header}
            <div className={cx(styles.body, bodyClassName)}>{children}</div>
            {footer && <div className={styles.footer}>{footer}</div>}
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
