import { cn } from "cn";
import { ChevronRight, GitBranch, Layers } from "lucide-react";

import { Link } from "@/components/link";
import { ThreadStateIcon } from "@/components/thread-state";
import { StackMenu } from "./stack-menu";
import type { components } from "@/lib/api/v1";

type Stack = components["schemas"]["StackDTO"];
type Entry = Stack["entries"][number];

const status = (entry: Entry) =>
  entry.merged
    ? "merged"
    : entry.state === "closed"
      ? "closed"
      : entry.draft
        ? "draft"
        : null;

/** The whole stack in one line under the title, base first, so a request never reads as standing alone. */
export function StackStrip({
  username,
  repo,
  current,
  stack,
  canManage = false,
}: {
  username: string;
  repo: string;
  current: number;
  stack: Stack;
  /** The viewer may change the stack: put a request on top, or unstack. */
  canManage?: boolean;
}) {
  const position = stack.entries.findIndex(({ number }) => number === current);
  return (
    <nav
      aria-label="Stack"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border bg-muted/30 px-3 py-2 text-sm"
    >
      <span className="flex items-center gap-1.5 font-medium">
        <Layers className="size-4" aria-hidden />
        Stack #{stack.number}
      </span>
      <ol className="flex min-w-0 flex-wrap items-center gap-1">
        <li className="flex items-center gap-1 text-muted-foreground">
          <GitBranch className="size-3.5" aria-hidden />
          <code className="text-xs">{stack.baseRef}</code>
        </li>
        {stack.entries.map((entry) => {
          const state = status(entry);
          return (
            <li key={entry.number} className="flex items-center gap-1">
              <ChevronRight
                className="size-3.5 text-muted-foreground"
                aria-hidden
              />
              <Link
                href={`/${username}/${repo}/pull/${entry.number}`}
                aria-current={entry.number === current ? "page" : undefined}
                title={state ? `${entry.title} (${state})` : entry.title}
                className={cn(
                  "flex items-center gap-1 rounded-md border border-transparent px-1.5 py-0.5 hover:bg-muted",
                  entry.number === current &&
                    "border-border bg-background font-medium shadow-xs",
                  entry.merged && "text-muted-foreground",
                )}
              >
                <ThreadStateIcon
                  isPullRequest
                  state={entry.merged ? "merged" : entry.state}
                  className="size-3.5"
                />
                #{entry.number}
              </Link>
            </li>
          );
        })}
      </ol>
      <div className="ml-auto flex items-center gap-2">
        {canManage && stack.open && (
          <StackMenu
            username={username}
            repo={repo}
            stackNumber={stack.number}
          />
        )}
        {position >= 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {position + 1} of {stack.entries.length}
          </span>
        )}
      </div>
    </nav>
  );
}
