import { ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";

const EVENTS: { on: "GitHub" | "Ghost"; what: string }[] = [
  { on: "Ghost", what: "Maya opens a pull request" },
  { on: "GitHub", what: "Actions passes the build" },
  { on: "GitHub", what: "Sam leaves a review" },
  { on: "Ghost", what: "Maya replies and pushes a fix" },
  { on: "GitHub", what: "Sam merges it" },
];

/** One pull request worked on from both hosts: each event starts on the line of the host it happened on and crosses to the other. */
export function SyncDiagram() {
  return (
    <figure className="overflow-hidden rounded-xl border bg-card">
      <div className="mx-auto max-w-2xl px-5 pt-5 sm:px-8 sm:pt-6">
        <div
          aria-hidden
          className="flex items-center justify-between pb-3 font-semibold"
        >
          <span>GitHub</span>
          <span className="text-sm text-primary">Ghost Sync</span>
          <span>Ghost</span>
        </div>
        <ol className="flex flex-col gap-5 border-x-2 pt-2 pb-6 text-[15px]">
          {EVENTS.map(({ on, what }) => (
            <li
              key={what}
              className={cn(
                "flex flex-col gap-1",
                on === "Ghost" && "text-right",
              )}
            >
              <span className="px-4">
                <span className="sr-only">On {on}: </span>
                {what}
              </span>
              <span
                aria-hidden
                className={cn(
                  "-mx-[5px] flex items-center text-primary",
                  on === "Ghost" && "rotate-180",
                )}
              >
                <span className="size-2 shrink-0 rounded-full bg-current" />
                <span className="h-px flex-1 bg-current" />
                <ChevronRight className="-ml-2.5 size-4 shrink-0" />
              </span>
            </li>
          ))}
        </ol>
      </div>
      <figcaption className="border-t px-5 py-3 text-center text-sm text-pretty text-muted-foreground">
        Work on whichever side you like. Both end up with the same pull request,
        and issues and branches cross the same way.
      </figcaption>
    </figure>
  );
}
