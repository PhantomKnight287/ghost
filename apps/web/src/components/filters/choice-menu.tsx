"use client";

import { FilterMenuButton } from "@/components/threads/filter-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Suggestion } from "@/lib/thread-search";

/** A filter with a few fixed choices. */
export function ChoiceMenu({
  label,
  isOn,
  options,
  chosen,
  onChoose,
}: {
  label: string;
  isOn: boolean;
  options: Suggestion[];
  /** The token of the option it stands at. */
  chosen: string | null;
  onChoose: (token: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterMenuButton label={label} isOn={isOn} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuRadioGroup value={chosen ?? ""}>
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.text}
              value={option.text}
              // Not the group's onValueChange, which stays silent when the chosen one is picked again to turn it off.
              onSelect={() => onChoose(option.text)}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
