"use client";

import { useQueryClient } from "@tanstack/react-query";
import { CheckCheck } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { markAllNotificationsRead } from "@/components/notifications/actions";
import {
  type notificationReasons,
  UNREAD_COUNT_KEY,
} from "@/components/notifications/common";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

type Filter = {
  repository?: string;
  reason?: (typeof notificationReasons)[number];
};

/** Marks what the filters keep, on this page and the next ones, and nothing else. */
export function MarkAllReadButton({ filter }: { filter: Filter }) {
  const queryClient = useQueryClient();
  const { execute, isExecuting } = useAction(markAllNotificationsRead, {
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: UNREAD_COUNT_KEY }),
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not mark notifications as read."),
  });

  return (
    <Button
      variant="outline"
      size="sm"
      className="mb-2 ml-auto"
      disabled={isExecuting}
      onClick={() => execute(filter)}
    >
      {isExecuting ? <Spinner /> : <CheckCheck data-icon="inline-start" />}
      {filter.repository || filter.reason
        ? "Mark these as read"
        : "Mark all as read"}
    </Button>
  );
}
