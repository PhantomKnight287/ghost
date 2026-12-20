"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { onActionFailure } from "@/components/pull-requests/action-failure";
import {
  addToStack,
  listStackCandidates,
  unstack,
} from "@/components/pull-requests/stack-actions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

/** What a writer can do to the stack, from the strip that shows it: put a request on top, or take the unmerged ones off. The requests that could go on top are read when the menu opens. */
export function StackMenu({
  username,
  repo,
  stackNumber,
}: {
  username: string;
  repo: string;
  stackNumber: number;
}) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const candidates = useAction(listStackCandidates, {
    onError: onActionFailure(
      "Could not read the open requests.",
      toast.error,
      refresh,
    ),
  });
  const add = useAction(addToStack, {
    onSuccess: () => {
      toast.success("Added to the stack.");
      refresh();
    },
    onError: onActionFailure(
      "Could not add to the stack.",
      toast.error,
      refresh,
    ),
  });
  const remove = useAction(unstack, {
    onSuccess: () => {
      toast.success("Unstacked.");
      refresh();
    },
    onError: onActionFailure("Could not unstack.", toast.error, refresh),
  });
  const busy = add.isPending || remove.isPending;

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) candidates.execute({ username, repo, stackNumber });
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs"
          disabled={busy}
        >
          {busy && <Spinner data-icon="inline-start" />}
          Manage stack
          <ChevronDown data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>Put on top of the stack</DropdownMenuLabel>
        {candidates.isPending || candidates.status === "idle" ? (
          <DropdownMenuItem disabled>Reading open requests…</DropdownMenuItem>
        ) : (candidates.result.data ?? []).length === 0 ? (
          <DropdownMenuItem disabled>
            No open request is based on the top one
          </DropdownMenuItem>
        ) : (
          candidates.result.data!.map((candidate) => (
            <DropdownMenuItem
              key={candidate.number}
              onClick={() =>
                add.execute({
                  username,
                  repo,
                  stackNumber,
                  numbers: [candidate.number],
                })
              }
            >
              <span className="truncate">
                #{candidate.number} {candidate.title}
              </span>
            </DropdownMenuItem>
          ))
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onClick={() => remove.execute({ username, repo, stackNumber })}
        >
          Unstack the unmerged requests
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
