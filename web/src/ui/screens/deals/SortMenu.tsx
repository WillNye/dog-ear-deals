import * as Menu from "@radix-ui/react-dropdown-menu";
import { ArrowDownUp, Check, ChevronDown } from "lucide-react";
import { Button, Chip, cx } from "../../components";
// The same menu look as FilterMenu, so sort and filters read as one toolbar.
import menu from "../../components/FilterMenu/FilterMenu.module.css";
import type { DealSort } from "../../../engine/api";
import { SORTS } from "./params";

export interface SortMenuProps {
  value: DealSort;
  onValueChange: (value: DealSort) => void;
  /** icon = the phone's square button beside search; chip = the desktop "Sort: Biggest discount" chip. */
  variant: "icon" | "chip";
  className?: string;
}

/** Sort: biggest discount (default), lowest price, newest, title, retailer. */
export function SortMenu({ value, onValueChange, variant, className }: SortMenuProps) {
  const current = SORTS.find((s) => s.value === value) ?? SORTS[0];
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        {variant === "icon" ? (
          <Button
            variant="line"
            iconOnly
            aria-label={`Sort: ${current.label}`}
            icon={<ArrowDownUp aria-hidden="true" />}
            className={className}
          />
        ) : (
          <Chip icon={<ArrowDownUp aria-hidden="true" />} iconAfter={<ChevronDown aria-hidden="true" />} className={className}>
            Sort: {current.label}
          </Chip>
        )}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={menu.content} align="end" sideOffset={6} collisionPadding={12}>
          <Menu.Label className={menu.label}>Sort by</Menu.Label>
          <Menu.RadioGroup value={value} onValueChange={(v) => onValueChange(v as DealSort)}>
            {SORTS.map((s) => (
              <Menu.RadioItem key={s.value} value={s.value} className={menu.item}>
                <span className={cx(menu.box, menu.radio)} aria-hidden="true">
                  {value === s.value && <Check />}
                </span>
                <span className={menu.text}>{s.label}</span>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
