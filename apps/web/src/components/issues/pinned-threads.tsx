"use client";

import { Ellipsis, MessageSquare } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { Link } from "@/components/link";
import { FromNowHoverCard } from "@/components/from-now-card";
import { pinIssue, unpinIssue } from "@/components/issues/pin-actions";
import { ThreadStateIcon } from "@/components/thread-state";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { UserLink } from "@/components/users/user-link";
import type { PinnedIssue } from "@/types/issue";

/** The issues or pull requests kept above a repository's list. Those who can write move and unpin them from each card's menu. */
export function PinnedThreads({
  username,
  repo,
  pinned,
  isPullRequest,
  canPin,
}: {
  username: string;
  repo: string;
  pinned: PinnedIssue[];
  isPullRequest: boolean;
  canPin: boolean;
}) {
  const onError = ({ error }: { error: { serverError?: string } }) =>
    toast.error(error.serverError ?? "Could not change the pins.");
  const pin = useAction(pinIssue, { onError });
  const unpin = useAction(unpinIssue, { onError });
  const isPending = pin.isPending || unpin.isPending;
  if (pinned.length === 0) return null;

  return (
    <ul
      aria-label={isPullRequest ? "Pinned pull requests" : "Pinned issues"}
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
    >
      {pinned.map((thread, position) => (
        <li
          key={thread.number}
          className="flex min-w-0 items-start gap-2 rounded-lg border p-3 text-sm"
        >
          <ThreadStateIcon
            isPullRequest={isPullRequest}
            state={thread.state}
            className="mt-0.5"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Link
              href={`/${username}/${repo}/${isPullRequest ? "pull" : "issues"}/${thread.number}`}
              className="line-clamp-2 font-medium break-words hover:underline"
            >
              {thread.title}
            </Link>
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="truncate">
                #{thread.number} opened{" "}
                <FromNowHoverCard date={thread.createdAt} /> by{" "}
                <UserLink
                  username={thread.authorUsername}
                  name={thread.authorName}
                  className="font-normal text-muted-foreground"
                />
              </span>
              {thread.commentCount > 0 && (
                <span className="ml-auto flex shrink-0 items-center gap-1 tabular-nums">
                  <MessageSquare aria-hidden className="size-3.5" />
                  <span className="sr-only">Comments:</span>
                  {thread.commentCount}
                </span>
              )}
            </p>
          </div>
          {canPin && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-mt-1 -mr-1 shrink-0"
                  disabled={isPending}
                  aria-label={`Pin options for #${thread.number}`}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={position === 0}
                  onSelect={() =>
                    pin.execute({
                      username,
                      repo,
                      number: thread.number,
                      position: position - 1,
                    })
                  }
                >
                  Move earlier
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={position === pinned.length - 1}
                  onSelect={() =>
                    pin.execute({
                      username,
                      repo,
                      number: thread.number,
                      position: position + 1,
                    })
                  }
                >
                  Move later
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() =>
                    unpin.execute({ username, repo, number: thread.number })
                  }
                >
                  Unpin
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </li>
      ))}
    </ul>
  );
}
