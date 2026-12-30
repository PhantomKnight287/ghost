"use client";

import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { updateNotificationSettings } from "@/components/notifications/actions";
import { CheckboxList } from "@/components/notifications/checkbox-list";
import {
  type EmailReason,
  emailReasons,
  type NotificationSettings,
} from "@/components/notifications/common";
import { EmailEventList } from "@/components/notifications/email-event-list";
import { Card } from "@/components/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldTitle,
} from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";

import { HourSelect } from "./hour-select";

const REASONS: Record<EmailReason, { label: string; description: string }> = {
  assigned: {
    label: "I am assigned",
    description: "Someone assigns you an issue or pull request.",
  },
  mentioned: {
    label: "I am mentioned",
    description: "Someone writes your @username.",
  },
  team_mentioned: {
    label: "A team I am on is mentioned",
    description: "Someone writes @organization/team.",
  },
  review_requested: {
    label: "My review is requested",
    description: "Yours, or that of a team you are on.",
  },
  participating: {
    label: "There is activity on a thread I took part in",
    description: "You opened it, commented, or were mentioned or assigned.",
  },
  watching: {
    label:
      "There is activity on repositories, issues and pull requests I watch",
    description: "A choice made on one of them overrides this.",
  },
};

const DIGESTS: Record<NotificationSettings["digest"], string> = {
  off: "As it happens",
  hourly: "Every hour",
  daily: "Once a day",
};

/** Saves each choice as it is made. */
export function NotificationSettingsForm({
  settings,
}: {
  settings: NotificationSettings;
}) {
  const { execute, isExecuting } = useAction(updateNotificationSettings, {
    onSuccess: () => toast.success("Notification settings saved"),
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not save this setting."),
  });
  // Hours are chosen on the clock the person is looking at.
  const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { quietStart, quietEnd } = settings;

  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">Email</h2>
        <Card className="flex flex-col gap-6 px-6 py-5">
          <CheckboxList
            legend="Email me when"
            options={emailReasons.map((value) => ({
              value,
              ...REASONS[value],
            }))}
            value={settings.emailReasons}
            disabled={isExecuting}
            onChange={(value) => execute({ emailReasons: value })}
          />
        </Card>
        <Card className="flex flex-col gap-6 px-6 py-5">
          <EmailEventList
            value={settings.emailEvents}
            disabled={isExecuting}
            onChange={(value) => execute({ emailEvents: value })}
          />
          <p className="text-sm text-muted-foreground">
            On threads you took part in and what you watch. Everything still
            reaches your inbox.
          </p>
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">Timing</h2>
        <Card className="flex flex-col gap-6 px-6 py-5">
          <Field orientation="responsive">
            <FieldContent>
              <FieldTitle>Email about what I watch</FieldTitle>
              <FieldDescription>
                Gathered into one summary, leaving out what you have read.
                Everything else is sent at once.
              </FieldDescription>
            </FieldContent>
            <div className="flex items-center gap-2">
              <Select
                value={settings.digest}
                disabled={isExecuting}
                onValueChange={(digest) =>
                  execute({
                    digest: digest as NotificationSettings["digest"],
                    timeZone: here(),
                  })
                }
              >
                <SelectTrigger aria-label="How often" className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(DIGESTS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {settings.digest === "daily" && (
                <HourSelect
                  label="Sent at"
                  value={settings.digestHour}
                  disabled={isExecuting}
                  onChange={(digestHour) =>
                    execute({ digestHour, timeZone: here() })
                  }
                />
              )}
            </div>
          </Field>

          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>Quiet hours</FieldTitle>
              <FieldDescription>
                Email waits until they end and arrives as one summary, mentions
                included.
              </FieldDescription>
            </FieldContent>
            <Switch
              aria-label="Quiet hours"
              checked={quietStart !== null}
              disabled={isExecuting}
              onCheckedChange={(checked) =>
                execute(
                  checked
                    ? { quietStart: 22, quietEnd: 7, timeZone: here() }
                    : { quietStart: null, quietEnd: null },
                )
              }
            />
          </Field>
          {quietStart !== null && quietEnd !== null && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              From
              <HourSelect
                label="Quiet hours start"
                value={quietStart}
                except={quietEnd}
                disabled={isExecuting}
                onChange={(next) =>
                  execute({ quietStart: next, quietEnd, timeZone: here() })
                }
              />
              to
              <HourSelect
                label="Quiet hours end"
                value={quietEnd}
                except={quietStart}
                disabled={isExecuting}
                onChange={(next) =>
                  execute({ quietStart, quietEnd: next, timeZone: here() })
                }
              />
            </div>
          )}
          {(settings.digest === "daily" || quietStart !== null) && (
            <p className="text-sm text-muted-foreground">
              Hours are in {settings.timeZone.replaceAll("_", " ")} time.
            </p>
          )}
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">Watch automatically</h2>
        <Card className="flex flex-col gap-6 px-6 py-5">
          <Field orientation="horizontal">
            <FieldTitle>Repositories I create</FieldTitle>
            <Switch
              aria-label="Watch repositories I create"
              className="ml-auto"
              checked={settings.autoWatchCreated}
              disabled={isExecuting}
              onCheckedChange={(autoWatchCreated) =>
                execute({ autoWatchCreated })
              }
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>Repositories I join</FieldTitle>
              <FieldDescription>
                By accepting an invitation or through a team.
              </FieldDescription>
            </FieldContent>
            <Switch
              aria-label="Watch repositories I join"
              checked={settings.autoWatchJoined}
              disabled={isExecuting}
              onCheckedChange={(autoWatchJoined) =>
                execute({ autoWatchJoined })
              }
            />
          </Field>
        </Card>
      </section>
    </>
  );
}

export function NotificationSettingsFormSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-96 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </section>
      <section className="flex flex-col gap-3">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </section>
      <section className="flex flex-col gap-3">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-28 w-full rounded-xl" />
      </section>
    </div>
  );
}
