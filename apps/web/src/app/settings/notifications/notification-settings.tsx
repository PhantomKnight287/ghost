"use client";

import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { setNotificationSettings } from "@/components/notifications/actions";
import { Card } from "@/components/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldTitle,
} from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";

const LABEL = "Email me about repositories, issues and pull requests I watch";

export function NotificationSettings({
  emailWatching,
}: {
  emailWatching: boolean;
}) {
  const { execute, isExecuting } = useAction(setNotificationSettings, {
    onSuccess: ({ input }) =>
      toast.success(
        input.emailWatching
          ? "Email is on for what you watch"
          : "Email is off for what you watch",
      ),
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not save this setting."),
  });

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">Email</h2>
      <Card className="px-6 py-5">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>{LABEL}</FieldTitle>
            <FieldDescription>
              Off, they reach only your inbox. A choice made on a repository, an
              issue or a pull request overrides this. Threads you take part in,
              mentions, assignments and review requests email you either way.
            </FieldDescription>
          </FieldContent>
          <Switch
            aria-label={LABEL}
            checked={emailWatching}
            disabled={isExecuting}
            onCheckedChange={(checked) => execute({ emailWatching: checked })}
          />
        </Field>
      </Card>
    </section>
  );
}

export function NotificationSettingsSkeleton() {
  return (
    <section className="flex flex-col gap-3">
      <Skeleton className="h-5 w-16" />
      <Skeleton className="h-28 w-full rounded-xl" />
    </section>
  );
}
