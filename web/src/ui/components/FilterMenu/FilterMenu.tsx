import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { Chip } from "../Chip/Chip";
import { cx } from "../cx";
import { formatCount } from "../formatCount";
import styles from "./FilterMenu.module.css";

export interface FilterOption {
  value: string;
  label: string;
  count?: number;
}

interface Common {
  /** Chip text, e.g. "Format". When something is selected the chip shows it (e.g. "Format: Ebook"). */
  label: string;
  options: FilterOption[];
  /** Optional heading inside the menu. */
  heading?: string;
  /** Leading chip icon (e.g. the sort icon). */
  icon?: ReactNode;
  className?: string;
}

export interface SingleFilterMenuProps extends Common {
  multiple?: false;
  /** Selected value, or "" for none / the default. */
  value: string;
  onValueChange: (value: string) => void;
  /** Value treated as "no filter" (chip unselected). Default "". */
  defaultValue?: string;
}

export interface MultiFilterMenuProps extends Common {
  multiple: true;
  value: string[];
  onValueChange: (value: string[]) => void;
}

export type FilterMenuProps = SingleFilterMenuProps | MultiFilterMenuProps;

function chipText(props: FilterMenuProps): { text: string; active: boolean } {
  const name = (v: string) => props.options.find((o) => o.value === v)?.label ?? v;
  if (props.multiple) {
    if (props.value.length === 0) return { text: props.label, active: false };
    if (props.value.length === 1) return { text: `${props.label}: ${name(props.value[0])}`, active: true };
    return { text: `${props.label}: ${props.value.length}`, active: true };
  }
  const def = props.defaultValue ?? "";
  if (props.value === def) return { text: props.label, active: false };
  return { text: `${props.label}: ${name(props.value)}`, active: true };
}

/** A filter chip that opens a menu (Radix DropdownMenu). Single choice (radio) or multiple (checkboxes). */
export function FilterMenu(props: FilterMenuProps) {
  const { text, active } = chipText(props);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <Chip selected={active} icon={props.icon} iconAfter={<ChevronDown aria-hidden="true" />} className={props.className}>
          {text}
        </Chip>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={styles.content} align="start" sideOffset={6} collisionPadding={12}>
          {props.heading && <Menu.Label className={styles.label}>{props.heading}</Menu.Label>}
          {props.multiple ? (
            <>
              {props.options.map((o) => {
                const checked = props.value.includes(o.value);
                return (
                  <Menu.CheckboxItem
                    key={o.value}
                    className={styles.item}
                    checked={checked}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(c) =>
                      props.onValueChange(c ? [...props.value, o.value] : props.value.filter((v) => v !== o.value))
                    }
                  >
                    <span className={styles.box} aria-hidden="true">
                      {checked && <Check />}
                    </span>
                    <span className={styles.text}>{o.label}</span>
                    {o.count !== undefined && <span className={styles.count}>{formatCount(o.count)}</span>}
                  </Menu.CheckboxItem>
                );
              })}
              {props.value.length > 0 && (
                <>
                  <Menu.Separator className={styles.sep} />
                  <Menu.Item className={cx(styles.item, styles.clear)} onSelect={() => props.onValueChange([])}>
                    Clear
                  </Menu.Item>
                </>
              )}
            </>
          ) : (
            <Menu.RadioGroup value={props.value} onValueChange={props.onValueChange}>
              {props.options.map((o) => (
                <Menu.RadioItem key={o.value} value={o.value} className={styles.item}>
                  <span className={cx(styles.box, styles.radio)} aria-hidden="true">
                    {props.value === o.value && <Check />}
                  </span>
                  <span className={styles.text}>{o.label}</span>
                  {o.count !== undefined && <span className={styles.count}>{formatCount(o.count)}</span>}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
