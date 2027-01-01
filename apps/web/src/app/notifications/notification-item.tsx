"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Mail, MailOpen, Tag } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { Link } from "@/components/link";
import { FromNowHoverCard } from "@/components/from-now-card";
import { setNotificationUnread } from "@/components/notifications/actions";
import {
  type Notification,
  UNREAD_COUNT_KEY,
} from "@/components/notifications/common";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ThreadStateIcon } from "@/components/thread-state";

const REASONS: Record<Notification["reason"], string> = {
  assigned: "Assigned",
  mentioned: "Mentioned",
  team_mentioned: "Team mentioned",
  author: "Author",
  subscribed: "Subscribed",
  watching: "Watching",
  review_requested: "Review requested",
};

const VERBS: Record<string, string> = {
  "issue.opened": "opened this",
  "issue.commented": "commented",
  "issue.edited": "added a mention",
  "issue.comment_edited": "added a mention",
  "pull_request.review_edited": "added a mention",
  "pull_request.review_comment_edited": "added a mention",
  "issue.labeled": "labeled this",
  "issue.closed": "closed this",
  "issue.reopened": "reopened this",
  "issue.assigned": "assigned someone",
  "pull_request.merged": "merged this",
  "pull_request.reviewed": "reviewed this",
  "pull_request.review_commented": "replied to a review",
  "pull_request.review_requested": "requested your review",
  "release.published": "published this release",
};

export function NotificationItem({
  notification,
}: {
  notification: Notification;
}) {
  const queryClient = useQueryClient();
  const { execute, isExecuting } = useAction(setNotificationUnread, {
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: UNREAD_COUNT_KEY }),
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not update this notification."),
  });

  const { repository, thread, release, unread } = notification;
  const page = thread
    ? `${thread.isPullRequest ? "pull" : "issues"}/${thread.number}`
    : `releases/tag/${encodeURIComponent(release?.tagName ?? "")}`;
  const href = `/${repository.owner}/${repository.slug}/${page}`;
  const ToggleIcon = unread ? MailOpen : Mail;

  return (
    <li
      className={cn(
        "flex items-center gap-3 px-4 py-3 text-sm",
        !unread && "text-muted-foreground",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          unread ? "bg-primary" : "bg-transparent",
        )}
      />
      {thread ? (
        <ThreadStateIcon
          isPullRequest={thread.isPullRequest}
          state={thread.state}
        />
      ) : (
        <Tag className="size-4 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-muted-foreground">
          {repository.owner}/{repository.slug}{" "}
          {thread ? `#${thread.number}` : release?.tagName}
        </p>
        <Link
          href={href}
          onClick={() =>
            unread && execute({ id: notification.id, unread: false })
          }
          className={cn(
            "block truncate hover:underline",
            unread && "font-medium",
          )}
        >
          {thread?.title ?? release?.title}
        </Link>
        <p className="truncate text-xs text-muted-foreground">
          {notification.actorName ?? notification.actorUsername ?? "Someone"}{" "}
          {VERBS[notification.eventType] ?? "updated this"} ·{" "}
          <FromNowHoverCard date={notification.updatedAt} />
        </p>
      </div>
      <Badge variant="outline" className="hidden shrink-0 sm:inline-flex">
        {REASONS[notification.reason]}
      </Badge>
      <Button
        variant="ghost"
        size="icon"
        disabled={isExecuting}
        aria-label={unread ? "Mark as read" : "Mark as unread"}
        title={unread ? "Mark as read" : "Mark as unread"}
        onClick={() => execute({ id: notification.id, unread: !unread })}
      >
        <ToggleIcon />
      </Button>
    </li>
  );
}
