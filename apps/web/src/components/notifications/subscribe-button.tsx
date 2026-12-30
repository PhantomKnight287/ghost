"use client";

import { Bell, BellMinus, BellOff, BellRing } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import { setThreadSubscription } from "./actions";
import type { ThreadSubscriptionState } from "./common";
import { DeliveryOptions } from "./delivery-options";

const DAY_MS = 24 * 60 * 60 * 1000;

export function SubscribeButton({
  username,
  repo,
  number,
  subscription: { subscribed, watching, email, emailDefault, mute, mutedUntil },
}: {
  username: string;
  repo: string;
  number: number;
  subscription: ThreadSubscriptionState;
}) {
  const { execute, isExecuting } = useAction(setThreadSubscription, {
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not change your subscription."),
  });
  const thread = { username, repo, number };

  if (!subscribed && !watching) {
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={isExecuting}
        title="You are notified here only when mentioned or assigned."
        onClick={() => execute({ ...thread, subscribed: true })}
      >
        {isExecuting ? <Spinner /> : <Bell data-icon="inline-start" />}
        Subscribe
      </Button>
    );
  }

  const until =
    mute === "mention"
      ? "you are mentioned"
      : mute === "close"
        ? "it closes"
        : mutedUntil && new Date(mutedUntil).toLocaleString();
  const muteFor = (days: number) =>
    execute({
      ...thread,
      subscribed: true,
      mute: "date",
      mutedUntil: new Date(Date.now() + days * DAY_MS).toISOString(),
    });
  const Icon = mute ? BellMinus : BellRing;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={isExecuting}
          title={
            mute
              ? "Activity here does not notify you."
              : watching
                ? "You are notified because you watch this repository."
                : "You are notified about activity here."
          }
        >
          {isExecuting ? <Spinner /> : <Icon data-icon="inline-start" />}
          {mute ? "Muted" : watching ? "Watching" : "Subscribed"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DeliveryOptions
          email={email}
          emailDefault={emailDefault}
          onEmailChange={(next) =>
            execute({ ...thread, subscribed: true, email: next })
          }
        />
        <DropdownMenuSeparator />
        {mute && <DropdownMenuLabel>Muted until {until}</DropdownMenuLabel>}
        {mute ? (
          <DropdownMenuItem
            onSelect={() =>
              execute({ ...thread, subscribed: true, mute: null })
            }
          >
            <BellRing />
            Unmute
          </DropdownMenuItem>
        ) : (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <BellMinus />
              Mute
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                onSelect={() =>
                  execute({ ...thread, subscribed: true, mute: "mention" })
                }
              >
                Until I am mentioned
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  execute({ ...thread, subscribed: true, mute: "close" })
                }
              >
                Until it closes
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => muteFor(1)}>
                For a day
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => muteFor(7)}>
                For a week
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        <DropdownMenuItem
          onSelect={() => execute({ ...thread, subscribed: false })}
        >
          <BellOff />
          Unsubscribe
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
