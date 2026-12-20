"use client";

import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { SidebarSectionHeader } from "@/components/issues/sidebar-section-header";
import { addToStack, unstack } from "@/components/pull-requests/stack-actions";
import { onActionFailure } from "@/components/pull-requests/action-failure";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { components } from "@/lib/api/v1";

type Stack = components["schemas"]["StackDTO"];

/** What a writer can do to the stack this request is in. The stack itself is the strip's to show, so this holds only the controls, and nothing for someone who cannot change it. */
export function StackPanel({
  username,
  repo,
  stack,
  canWrite,
  candidates,
}: {
  username: string;
  repo: string;
  stack: Stack;
  canWrite: boolean;
  /** Open requests in no stack that could go on top, which the API still judges. */
  candidates: { number: number; title: string }[];
}) {
  if (!canWrite) return null;
  return (
    <section className="flex flex-col gap-1" aria-label="Stack">
      <SidebarSectionHeader title={`Stack #${stack.number}`} />
      <StackActions
        username={username}
        repo={repo}
        stack={stack}
        candidates={candidates}
      />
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
  const add = useAction(addToStack, {
    onSuccess: done("Added to the stack."),
    onError: onActionFailure("Could not add to the stack.", toast.error, () =>
      router.refresh(),
    ),
  });
  const remove = useAction(unstack, {
    onSuccess: done("Unstacked."),
    onError: onActionFailure("Could not unstack.", toast.error, () =>
      router.refresh(),
    ),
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
      {stack.open && (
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
      )}
    </div>
  );
}
