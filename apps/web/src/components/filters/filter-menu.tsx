"use client";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** A filter in the list's header: a button marked while its filter is on, over a searchable list. `children` gets the way to close it, and mounts afresh each time it opens. */
export function FilterMenu({
  label,
  isOn,
  children,
}: {
  label: string;
  isOn: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FilterMenuButton label={label} isOn={isOn} />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={`Filter by ${label.toLowerCase()}`}
        className="w-72 gap-0 overflow-hidden p-0"
      >
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

export function FilterMenuButton({
  label,
  isOn,
  ...props
}: { label: string; isOn: boolean } & React.ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      size="sm"
      data-on={isOn || undefined}
      className={cn("text-muted-foreground data-on:text-primary")}
      {...props}
    >
      {label}
      <ChevronDown data-icon="inline-end" />
    </Button>
  );
}
