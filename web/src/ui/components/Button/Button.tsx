import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cx } from "../cx";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "secondary" | "tint" | "line" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonStyleProps {
  /** primary = tangerine with an ember fold; secondary = sunk fill; tint = ink-tint fill; line = white with hairline;
   *  ghost = no fill; danger = ember text for destructive actions. Default secondary. */
  variant?: ButtonVariant;
  /** sm 36px, md 44px, lg 52px (phone CTAs). Default md. */
  size?: ButtonSize;
  /** Square icon-only button. Give it an aria-label. */
  iconOnly?: boolean;
  /** Full width. */
  block?: boolean;
}

/** The class list for a button look; use it to style a router <Link> as a button. */
export function buttonClass({ variant = "secondary", size = "md", iconOnly, block }: ButtonStyleProps = {}, extra?: string) {
  return cx(
    styles.btn,
    styles[variant],
    size !== "md" && styles[size],
    iconOnly && styles.iconOnly,
    block && styles.block,
    extra,
  );
}

interface ContentProps {
  /** Leading icon (e.g. a lucide icon element). */
  icon?: ReactNode;
  /** Trailing icon. */
  iconAfter?: ReactNode;
  children?: ReactNode;
}

export type ButtonProps = ButtonStyleProps & ContentProps & ButtonHTMLAttributes<HTMLButtonElement>;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, iconOnly, block, icon, iconAfter, className, children, type = "button", ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} data-variant={variant ?? "secondary"} className={buttonClass({ variant, size, iconOnly, block }, className)} {...rest}>
      {icon}
      {children}
      {iconAfter}
    </button>
  );
});

export type LinkButtonProps = ButtonStyleProps & ContentProps & AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** A button-styled anchor for external links (View deal). External links open in a new tab safely by default. */
export const LinkButton = forwardRef<HTMLAnchorElement, LinkButtonProps>(function LinkButton(
  { variant, size, iconOnly, block, icon, iconAfter, className, children, target = "_blank", rel, ...rest },
  ref,
) {
  return (
    <a
      ref={ref}
      target={target}
      data-variant={variant ?? "secondary"}
      rel={rel ?? (target === "_blank" ? "noopener noreferrer" : undefined)}
      className={buttonClass({ variant, size, iconOnly, block }, className)}
      {...rest}
    >
      {icon}
      {children}
      {iconAfter}
    </a>
  );
});
