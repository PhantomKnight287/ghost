"use client";

import { Eye, EyeOff, SlidersHorizontal } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import { setRepositoryWatch } from "./actions";
import { type RepositoryWatch, type WatchLevel, watchLevels } from "./common";
import { CustomWatchDialog } from "./custom-watch-dialog";
import { DeliveryOptions } from "./delivery-options";

const LEVELS: Record<WatchLevel, { label: string; description: string }> = {
  participating: {
    label: "Participating and @mentions",
    description: "Only threads you take part in or are mentioned in.",
  },
  all: {
    label: "All activity",
    description: "Every issue, pull request and release.",
  },
  custom: {
    label: "Custom",
    description: "The kinds of activity and labels you choose.",
  },
  ignore: {
    label: "Ignore",
    description: "Nothing, not even mentions.",
  },
};

export function WatchButton({
  username,
  repo,
  watch,
}: {
  username: string;
  repo: string;
  watch: RepositoryWatch;
}) {
  const [customizing, setCustomizing] = useState(false);
  const { execute, isExecuting } = useAction(setRepositoryWatch, {
    onSuccess: () => setCustomizing(false),
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not change how you watch this."),
  });
  const { level } = watch;
  const isWatching = level === "all" || level === "custom";
  const Icon = level === "ignore" ? EyeOff : Eye;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" disabled={isExecuting}>
            {isExecuting ? <Spinner /> : <Icon data-icon="inline-start" />}
            {isWatching ? "Unwatch" : "Watch"}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuRadioGroup
            value={level}
            onValueChange={(next) =>
              next === "custom"
                ? setCustomizing(true)
                : execute({
                    username,
                    repo,
                    level: next as WatchLevel,
                    // Only Custom shows a narrowing, so it must not outlast it.
                    emailEvents: null,
                  })
            }
          >
            {watchLevels.map((value) => (
              <DropdownMenuRadioItem key={value} value={value}>
                <div className="flex flex-col">
                  <span className="font-medium">{LEVELS[value].label}</span>
                  <span className="text-xs text-muted-foreground">
                    {LEVELS[value].description}
                  </span>
                </div>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {isWatching && (
            <>
              <DropdownMenuSeparator />
              <DeliveryOptions
                email={watch.email}
                emailDefault={watch.emailDefault}
                onEmailChange={(email) =>
                  execute({
                    username,
                    repo,
                    level,
                    email,
                    activities: watch.activities ?? undefined,
                    labels: watch.labels,
                  })
                }
              />
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setCustomizing(true)}>
                <SlidersHorizontal />
                Customize…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {customizing && (
        <CustomWatchDialog
          username={username}
          repo={repo}
          watch={watch}
          saving={isExecuting}
          onClose={() => setCustomizing(false)}
          onSave={(custom) =>
            execute({ username, repo, level: "custom", ...custom })
          }
        />
      )}
    </>
  );
}
