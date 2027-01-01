"use client";

import { ListFilter } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A list's filter menus in a row, which a phone has no room for: there they wait behind one button that says how many are on. */
export function FilterFold({
  active,
  children,
}: {
  active: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        className="ml-auto text-muted-foreground sm:hidden"
        onClick={() => setOpen(!open)}
      >
        <ListFilter data-icon="inline-start" />
        Filter
        {active > 0 && (
          <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
            {active}
          </span>
        )}
      </Button>
      <div
        className={cn(
          "flex flex-wrap items-center gap-1 max-sm:basis-full sm:ml-auto",
          !open && "max-sm:hidden",
        )}
      >
        {children}
      </div>
    </>
  );
}
