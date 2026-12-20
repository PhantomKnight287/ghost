"use client";

import { cn } from "cn";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { SidebarSectionHeader } from "@/components/issues/sidebar-section-header";
import { addToStack, unstack } from "@/components/pull-requests/stack-actions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ThreadStateIcon } from "@/components/thread-state";
import type { components } from "@/lib/api/v1";

type Stack = components["schemas"]["StackDTO"];
type Entry = Stack["entries"][number];

const label = (entry: Entry) =>
  entry.merged
    ? "Merged"
    : entry.state === "closed"
      ? "Closed"
      : entry.draft
        ? "Draft"
        : null;

/** The stack this request is in, bottom first, with what a writer can do to it. */
export function StackPanel({
  username,
  repo,
  current,
  stack,
  canWrite,
  candidates,
}: {
  username: string;
  repo: string;
  current: number;
  stack: Stack;
  canWrite: boolean;
  /** Open requests in no stack that could go on top, which the API still judges. */
  candidates: { number: number; title: string }[];
}) {
  return (
    <section className="flex flex-col gap-2" aria-label="Stack">
      <SidebarSectionHeader title={`Stack #${stack.number}`} />
      <ol className="flex flex-col text-sm">
        {stack.entries.map((entry) => (
          <li key={entry.number}>
            <Link
              href={`/${username}/${repo}/pull/${entry.number}`}
              aria-current={entry.number === current ? "page" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1 hover:bg-muted",
                entry.number === current && "bg-muted font-medium",
                entry.merged && "text-muted-foreground",
              )}
            >
              <ThreadStateIcon
                isPullRequest
                state={entry.merged ? "merged" : entry.state}
              />
              <span className="min-w-0 truncate">{entry.title}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {label(entry) ?? `#${entry.number}`}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      {canWrite && (
        <StackActions
          username={username}
          repo={repo}
          stack={stack}
          candidates={candidates}
        />
      )}
    </section>
  );
}

function StackActions({
  username,
  repo,
  stack,
  candidates,
}: {
  username: string;
  repo: string;
  stack: Stack;
  candidates: { number: number; title: string }[];
}) {
  const router = useRouter();
  const done = (message: string) => () => {
    toast.success(message);
    router.refresh();
  };
  const failed =
    (fallback: string) =>
    ({ error }: { error: { serverError?: string } }) => {
      toast.error(error.serverError ?? fallback);
      // The stack may have changed under this page; show what it is now.
      router.refresh();
    };
  const add = useAction(addToStack, {
    onSuccess: done("Added to the stack."),
    onError: failed("Could not add to the stack."),
  });
  const remove = useAction(unstack, {
    onSuccess: done("Unstacked."),
    onError: failed("Could not unstack."),
  });
  const busy = add.isPending || remove.isPending;

  return (
    <div className="flex flex-col gap-1">
      {stack.open && candidates.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-xs font-medium text-muted-foreground">
            Add a request
          </h3>
          {candidates.map((candidate) => (
            <Button
              key={candidate.number}
              variant="outline"
              size="sm"
              className="justify-start"
              disabled={busy}
              onClick={() =>
                add.execute({
                  username,
                  repo,
                  stackNumber: stack.number,
                  numbers: [candidate.number],
                })
              }
            >
              <span className="min-w-0 truncate">
                #{candidate.number} {candidate.title}
              </span>
            </Button>
          ))}
        </div>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="justify-start text-destructive"
        disabled={busy}
        onClick={() =>
          remove.execute({ username, repo, stackNumber: stack.number })
        }
      >
        {remove.isPending && <Spinner data-icon="inline-start" />}
        Unstack
      </Button>
    </div>
  );
}
