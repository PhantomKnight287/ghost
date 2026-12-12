"use client";

import { RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Rewinds every animation in the block it sits in, so a replayed session plays from the first keystroke again. */
export function ReplayButton({ className }: { className?: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label="Replay"
      title="Replay"
      className={className}
      onClick={(event) => {
        for (const animation of event.currentTarget
          .closest("pre")
          ?.getAnimations({ subtree: true }) ?? []) {
          animation.currentTime = 0;
          animation.play();
        }
      }}
    >
      <RotateCcw />
    </Button>
  );
}
