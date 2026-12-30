"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { apiClient, unwrap } from "@/lib/api/client";

import { CheckboxList } from "./checkbox-list";
import {
  type EmailEvent,
  emailEvents,
  type RepositoryWatch,
  type WatchActivity,
  watchActivities,
} from "./common";
import { EmailEventList } from "./email-event-list";

const ACTIVITIES: Record<WatchActivity, string> = {
  issues: "Issues",
  pull_requests: "Pull requests",
  releases: "Releases",
};

export type CustomWatch = {
  activities: WatchActivity[];
  labels: string[];
  emailEvents: EmailEvent[] | null;
};

/** What to hear about from one repository. Mounted while open, so it starts from the watch as it is. */
export function CustomWatchDialog({
  username,
  repo,
  watch,
  saving,
  onSave,
  onClose,
}: {
  username: string;
  repo: string;
  watch: RepositoryWatch;
  saving: boolean;
  onSave: (custom: CustomWatch) => void;
  onClose: () => void;
}) {
  const [activities, setActivities] = useState<WatchActivity[]>(
    watch.activities ?? [...watchActivities],
  );
  const [labels, setLabels] = useState(watch.labels);
  const [events, setEvents] = useState(watch.emailEvents);
  const { data, error } = useQuery({
    queryKey: ["labels", username, repo],
    queryFn: () =>
      unwrap(
        apiClient.GET("/api/repositories/{username}/{repo}/labels", {
          params: { path: { username, repo } },
        }),
      ),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Customize watching</DialogTitle>
          <DialogDescription>
            Threads you take part in and mentions still reach you.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            onSave({ activities, labels, emailEvents: events });
          }}
        >
          <CheckboxList
            legend="Hear about"
            options={watchActivities.map((value) => ({
              value,
              label: ACTIVITIES[value],
            }))}
            value={activities}
            onChange={setActivities}
          />
          {error ? (
            <p className="text-sm text-destructive">{error.message}</p>
          ) : !data ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            data.labels.length > 0 && (
              <CheckboxList
                legend="Only issues and pull requests labeled"
                options={data.labels.map(({ name, description }) => ({
                  value: name,
                  label: name,
                  description: description ?? undefined,
                }))}
                value={labels}
                onChange={setLabels}
              />
            )
          )}
          <div className="flex flex-col gap-4">
            <Field orientation="horizontal">
              <FieldLabel htmlFor="watch-email-events">
                Choose what emails me here
              </FieldLabel>
              <Switch
                id="watch-email-events"
                checked={events !== null}
                onCheckedChange={(checked) =>
                  setEvents(checked ? [...emailEvents] : null)
                }
              />
            </Field>
            {events && <EmailEventList value={events} onChange={setEvents} />}
          </div>
          <DialogFooter>
            <Button type="submit" disabled={saving || activities.length === 0}>
              {saving && <Spinner />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
