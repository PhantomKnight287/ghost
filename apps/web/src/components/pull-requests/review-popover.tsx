"use client";

import { type ReactNode, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

const subscribeToNothing = () => () => {};

/** The button in the diff's bar that opens the form submitting a review. */
export function ReviewPopover({
  open,
  onOpenChange,
  pendingCount,
  children,
}: {
  /** Held by the owner of the form, which closes it once the review is sent. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  pendingCount: number;
  children: ReactNode;
}) {
  // The form stays mounted in a node of its own that the popover borrows while open, so closing it drops neither an upload nor a submit still in flight.
  const [held] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  const hydrated = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button size="sm">
            Review changes{pendingCount > 0 && ` (${pendingCount})`}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-[min(32rem,90vw)] p-0"
          ref={(element) => {
            if (element && held) element.append(held);
          }}
        />
      </Popover>
      {hydrated && held && createPortal(children, held)}
    </>
  );
}
