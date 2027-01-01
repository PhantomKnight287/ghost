"use client";

import { qualifier } from "@ghost/issue-search";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { ProfileAvatar } from "@/components/users/profile-avatar";
import { UserName } from "@/components/users/user-link";
import { suggestUsers } from "@/lib/suggestions";

/** People to filter by, looked up by the start of a name, those involved in the repository first. The viewer is written `@me`, so the link means whoever opens it. */
export function PersonOptions({
  username,
  repo,
  viewer,
  filter,
  chosen,
  onChoose,
}: {
  username: string;
  repo: string;
  viewer: string | undefined;
  filter: "author" | "assignee";
  /** The token the filter stands at, such as `author:ada`. */
  chosen: string | null;
  onChoose: (token: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const [search] = useDebouncedValue(typed.trim(), { wait: 200 });
  const { data = [], isFetching } = useQuery({
    queryKey: ["user-suggestions", username, repo, search],
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    queryFn: () => suggestUsers({ username, repo }, search),
  });

  const known = new Map(data.map((user) => [user.username, user]));
  const standing = chosen?.startsWith(`${filter}:`)
    ? chosen.slice(filter.length + 1)
    : undefined;
  const current = standing === "@me" ? viewer : standing;
  // Before anything is typed, whoever is chosen and the viewer lead, though neither may be among the few the API suggests.
  const names = search
    ? [...known.keys()]
    : [
        ...new Set(
          [current, viewer, ...known.keys()].filter(
            (name) => name !== undefined,
          ),
        ),
      ];

  return (
    <Command shouldFilter={false}>
      <CommandInput
        placeholder="Find a person"
        value={typed}
        onValueChange={setTyped}
      />
      <CommandList>
        <CommandEmpty>
          {isFetching ? "Searching…" : "No one by that name."}
        </CommandEmpty>
        {filter === "assignee" && !search && (
          <CommandItem
            value="no:assignee"
            checked={chosen === "no:assignee"}
            onSelect={() => onChoose("no:assignee")}
          >
            No one assigned
          </CommandItem>
        )}
        {names.map((name) => {
          const user = known.get(name);
          const isViewer = name === viewer;
          return (
            <CommandItem
              key={name}
              value={name}
              checked={name.toLowerCase() === current?.toLowerCase()}
              onSelect={() =>
                onChoose(
                  name === current && chosen
                    ? chosen
                    : qualifier(filter, isViewer ? "@me" : name),
                )
              }
            >
              <ProfileAvatar
                name={user?.name ?? name}
                image={user?.image}
                className="size-5"
                fallbackClassName="text-[10px]"
              />
              <span className="flex min-w-0 items-center gap-1 font-medium">
                <UserName username={name} name={user?.name} />
              </span>
              <span className="truncate text-muted-foreground">
                {isViewer ? "you" : name}
              </span>
            </CommandItem>
          );
        })}
      </CommandList>
    </Command>
  );
}
