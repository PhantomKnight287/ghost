import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** GitHub ⇄ Ghost Sync ⇄ Ghost, side by side from `md` up and stacked below it. */
export function SyncDiagram() {
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-stretch">
      <Side name="github.com/you/app">
        Actions, review bots, everyone who hasn’t switched
      </Side>
      <Arrow />
      <Side name="Ghost Sync" highlight>
        Webhooks on both sides, plus a regular pass for anything missed
      </Side>
      <Arrow />
      <Side name="ghost/you/app">
        Where you keep working when GitHub is down
      </Side>
    </div>
  );
}

function Side({
  name,
  highlight = false,
  children,
}: {
  name: string;
  highlight?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-1 flex-col gap-1 rounded-xl border p-4",
        highlight && "border-primary bg-primary/10",
      )}
    >
      <span className="font-semibold">{name}</span>
      <span className="text-sm text-muted-foreground">{children}</span>
    </div>
  );
}

function Arrow() {
  return (
    <span
      aria-hidden
      className="self-center text-xl text-primary max-md:rotate-90"
    >
      ⇄
    </span>
  );
}
