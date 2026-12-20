"use client";

import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { SidebarSectionHeader } from "@/components/issues/sidebar-section-header";
import { onActionFailure } from "@/components/pull-requests/action-failure";
import { createStack } from "@/components/pull-requests/stack-actions";
import { Button } from "@/components/ui/button";

/** Starts a stack from a request that is in none: this one at the bottom and the picked one on top. The API judges the chain, so a refusal shows its message. */
export function StackWith({
  username,
  repo,
  number,
  candidates,
}: {
  username: string;
  repo: string;
  number: number;
  /** Open requests in no stack whose base is this request's head. */
  candidates: { number: number; title: string }[];
}) {
  const router = useRouter();
  const create = useAction(createStack, {
    onSuccess: () => {
      toast.success("Stack created.");
      router.refresh();
    },
    onError: onActionFailure("Could not create the stack.", toast.error, () =>
      router.refresh(),
    ),
  });
  if (candidates.length === 0) return null;

  return (
    <section className="flex flex-col gap-1" aria-label="Start a stack">
      <SidebarSectionHeader title="Stack with…" />
      {candidates.map((candidate) => (
        <Button
          key={candidate.number}
          variant="outline"
          size="sm"
          className="justify-start"
          disabled={create.isPending}
          onClick={() =>
            create.execute({
              username,
              repo,
              numbers: [number, candidate.number],
            })
          }
        >
          <span className="min-w-0 truncate">
            #{candidate.number} {candidate.title}
          </span>
        </Button>
      ))}
    </section>
  );
}
