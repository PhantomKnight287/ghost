"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@tanstack/react-pacer";
import {
  BookMarked,
  CircleDot,
  Code2,
  File,
  GitPullRequest,
  Search,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";

import { ThreadStateIcon } from "@/components/thread-state";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { apiClient, unwrap } from "@/lib/api/client";
import { rankPaths } from "@/lib/fuzzy-path";
import { revisionHref } from "@/lib/revision";
import { suggestIssues } from "@/lib/suggestions";
import { threadListHref } from "@/lib/thread-search";

const SHOWN = 5;

/** The header's one way into search: type once, then pick where to look. In a repository it also jumps straight to its issues, pull requests and files. */
export function HeaderSearch({
  repository,
}: {
  repository?: { owner: string; slug: string; defaultBranch: string | null };
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const text = typed.trim();
  const [search] = useDebouncedValue(text, { wait: 200 });

  // Form fields are ignored by default, so a slash typed into one stays there.
  useHotkeys("/", () => setOpen(true), { preventDefault: true, useKey: true });

  const { owner = "", slug = "", defaultBranch = null } = repository ?? {};
  const base = `/${owner}/${slug}`;
  const canJump = open && repository !== undefined && search !== "";
  const { data: threads = [] } = useQuery({
    queryKey: ["issue-suggestions", owner, slug, search],
    enabled: canJump,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    queryFn: () => suggestIssues({ username: owner, repo: slug }, search),
  });
  const { data: files } = useQuery({
    queryKey: ["repository-paths", owner, slug, defaultBranch],
    enabled: canJump && defaultBranch !== null,
    staleTime: 60_000,
    queryFn: () =>
      unwrap(
        apiClient.GET("/api/repositories/{username}/{slug}/paths", {
          params: {
            path: { username: owner, slug },
            query: { ref: defaultBranch ?? undefined },
          },
        }),
      ),
  });
  const paths = text ? rankPaths(files?.paths ?? [], text, SHOWN) : [];

  const withQuery = (pathname: string, params: Record<string, string>) => {
    const kept = Object.entries(params).filter(([, value]) => value);
    return kept.length ? `${pathname}?${new URLSearchParams(kept)}` : pathname;
  };
  const threadsHref = (kind: "issues" | "pulls") =>
    threadListHref(
      { username: owner, repo: slug },
      kind,
      text && `${kind === "issues" ? "is:issue" : "is:pr"} ${text}`,
    );
  const places = [
    ...(repository
      ? [
          {
            label: "Code in this repository",
            Icon: Code2,
            href: withQuery(`${base}/search`, { q: text }),
          },
          {
            label: "Issues in this repository",
            Icon: CircleDot,
            href: threadsHref("issues"),
          },
          {
            label: "Pull requests in this repository",
            Icon: GitPullRequest,
            href: threadsHref("pulls"),
          },
        ]
      : []),
    {
      label: "Repositories on Ghost",
      Icon: BookMarked,
      href: withQuery("/search", { q: text }),
    },
    {
      label: "Code in all public repositories",
      Icon: Code2,
      href: withQuery("/search", { q: text, type: "code" }),
    },
  ];

  const go = (href: string) => {
    setOpen(false);
    setTyped("");
    router.push(href);
  };

  return (
    <>
      <Button
        variant="outline"
        aria-label="Search"
        aria-keyshortcuts="/"
        className="font-normal text-muted-foreground max-sm:size-8 max-sm:border-transparent max-sm:px-0! sm:w-56 sm:justify-start"
        onClick={() => setOpen(true)}
      >
        <Search data-icon="inline-start" />
        <span className="max-sm:hidden">Search or jump to</span>
        <kbd className="ml-auto rounded border px-1 font-mono text-xs max-sm:hidden">
          /
        </kbd>
      </Button>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Search"
        description="Type what to look for, then choose where."
        shouldFilter={false}
        className="top-20 translate-y-0 sm:max-w-xl"
      >
        <CommandInput
          placeholder="Search or jump to"
          value={typed}
          onValueChange={setTyped}
        />
        <CommandList className="max-h-[60vh]">
          <CommandGroup>
            {places.map(({ label, Icon, href }) => (
              <CommandItem key={label} value={label} onSelect={() => go(href)}>
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                {text ? (
                  <>
                    <span className="min-w-0 truncate">{text}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {label}
                    </span>
                  </>
                ) : (
                  label
                )}
              </CommandItem>
            ))}
          </CommandGroup>
          {text && threads.length + paths.length > 0 && (
            <CommandGroup heading="Jump to">
              {threads
                .slice(0, SHOWN)
                .map(({ number, title, state, isPullRequest }) => (
                  <CommandItem
                    key={number}
                    value={`#${number}`}
                    onSelect={() =>
                      go(
                        `${base}/${isPullRequest ? "pull" : "issues"}/${number}`,
                      )
                    }
                  >
                    <ThreadStateIcon
                      isPullRequest={isPullRequest}
                      state={state}
                    />
                    <span className="min-w-0 truncate">{title}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      #{number}
                    </span>
                  </CommandItem>
                ))}
              {paths.map((path) => (
                <CommandItem
                  key={path}
                  value={path}
                  onSelect={() =>
                    go(revisionHref(base, "blob", defaultBranch!, path))
                  }
                >
                  <File className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate font-mono text-xs">
                    {path}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </CommandDialog>
    </>
  );
}
