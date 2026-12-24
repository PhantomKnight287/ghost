import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";

const ROWS: {
  kind: string;
  /** Where the item was made; the other side holds the copy. */
  from: "github" | "ghost" | "both";
  github: [title: string, detail: string];
  ghost: [title: string, detail: string];
}[] = [
  {
    kind: "Code",
    from: "both",
    github: ["main", "4f2c1e9"],
    ghost: ["main", "4f2c1e9"],
  },
  {
    kind: "Pull requests",
    from: "ghost",
    github: ["Fix deploy", "#128"],
    ghost: ["Fix deploy", "#94"],
  },
  {
    kind: "Checks",
    from: "github",
    github: ["build", "passed"],
    ghost: ["build", "passed"],
  },
  {
    kind: "Reviews",
    from: "github",
    github: ["Approved", "on #128"],
    ghost: ["Approved", "on #94"],
  },
];

const DIRECTIONS = {
  github: "copied from GitHub to Ghost",
  ghost: "copied from Ghost to GitHub",
  both: "kept the same on both",
};

/** One repository on GitHub and on Ghost, item by item, with an arrow from where each was made to its copy. */
export function SyncDiagram() {
  return (
    <figure className="overflow-hidden rounded-xl border bg-card">
      <table className="w-full table-fixed border-collapse text-sm sm:text-[15px]">
        <colgroup>
          <col />
          <col className="w-24 sm:w-2/5" />
          <col />
        </colgroup>
        <thead>
          <tr className="border-b">
            <th scope="col" className="py-4 pl-3 text-right sm:pl-5">
              <span className="block font-semibold">GitHub</span>
              <span className="block font-mono text-xs font-normal text-muted-foreground">
                you/app
              </span>
            </th>
            <th
              scope="col"
              className="px-2 text-center text-xs font-semibold text-primary sm:text-sm"
            >
              Ghost Sync
            </th>
            <th scope="col" className="py-4 pr-3 text-left sm:pr-5">
              <span className="block font-semibold">Ghost</span>
              <span className="block font-mono text-xs font-normal text-muted-foreground">
                you/app
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map(({ kind, from, github, ghost }) => (
            <tr key={kind}>
              <Item
                item={github}
                copy={from === "ghost"}
                className="text-right"
              />
              <td className="px-2 py-3 text-center sm:px-4">
                <span className="block text-xs text-muted-foreground">
                  {kind}
                </span>
                <span className="sr-only">{DIRECTIONS[from]}</span>
                <span
                  aria-hidden
                  className="flex h-4 items-center text-primary"
                >
                  {from === "github" ? (
                    <Origin />
                  ) : (
                    <ChevronLeft className="-mr-2.5 size-4 shrink-0" />
                  )}
                  <span className="h-px flex-1 bg-current" />
                  {from === "ghost" ? (
                    <Origin />
                  ) : (
                    <ChevronRight className="-ml-2.5 size-4 shrink-0" />
                  )}
                </span>
              </td>
              <Item item={ghost} copy={from === "github"} />
            </tr>
          ))}
        </tbody>
      </table>
      <figcaption className="border-t px-5 py-3 text-center text-sm text-muted-foreground">
        Webhooks carry each change across, and a regular pass picks up anything
        they missed.
      </figcaption>
    </figure>
  );
}

function Item({
  item: [title, detail],
  copy,
  className,
}: {
  item: [title: string, detail: string];
  copy: boolean;
  className?: string;
}) {
  return (
    <td className={cn("py-3 first:pl-3 last:pr-3 sm:first:pl-5", className)}>
      <span
        className={cn("block", copy ? "text-muted-foreground" : "font-medium")}
      >
        {title}
      </span>
      <span className="block font-mono text-xs text-muted-foreground">
        {detail}
      </span>
    </td>
  );
}

function Origin() {
  return <span className="size-1.5 shrink-0 rounded-full bg-current" />;
}
