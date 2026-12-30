"use client";

import { Bell, BellOff, BellRing } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import { setThreadSubscription } from "./actions";
import { DeliveryOptions } from "./delivery-options";

export function SubscribeButton({
  username,
  repo,
  number,
  subscribed,
  email,
}: {
  username: string;
  repo: string;
  number: number;
  subscribed: boolean;
  email: boolean;
}) {
  const { execute, isExecuting } = useAction(setThreadSubscription, {
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not change your subscription."),
  });
  const thread = { username, repo, number };

  if (!subscribed) {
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

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={isExecuting}
          title="You are notified about activity here."
        >
          {isExecuting ? <Spinner /> : <BellRing data-icon="inline-start" />}
          Subscribed
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DeliveryOptions
          email={email}
          onEmailChange={(next) =>
            execute({ ...thread, subscribed: true, email: next })
          }
        />
        <DropdownMenuSeparator />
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
