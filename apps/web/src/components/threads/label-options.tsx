"use client";

import { useState } from "react";

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";

type Label = { name: string; color: string; description?: string | null };

/** The repository's labels, searchable, any number of which can be on. */
export function LabelOptions({
  labels,
  selected,
  onToggle,
}: {
  labels: Label[];
  /** Lower-case names. */
  selected: string[];
  onToggle: (name: string) => void;
}) {
  const isOn = ({ name }: Label) => selected.includes(name.toLowerCase());
  // Those on lead the list as it opens, and stay put while more are picked.
  const [ordered] = useState(() => [
    ...labels.filter(isOn),
    ...labels.filter((label) => !isOn(label)),
  ]);

  return (
    <Command>
      <CommandInput placeholder="Find a label" />
      <CommandList>
        <CommandEmpty>No label by that name.</CommandEmpty>
        {ordered.map((label) => (
          <CommandItem
            key={label.name}
            value={label.name}
            keywords={label.description ? [label.description] : undefined}
            checked={isOn(label)}
            onSelect={() => onToggle(label.name)}
          >
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: `#${label.color}` }}
            />
            <span className="min-w-0">
              <span className="block truncate">{label.name}</span>
              {label.description && (
                <span className="block truncate text-xs text-muted-foreground">
                  {label.description}
                </span>
              )}
            </span>
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  );
}
