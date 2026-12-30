import {
  type InfiniteData,
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { type Activity, type ActivityPage, api, HOST } from "@/lib/api.ts";
import { dayOf, exactTime } from "@/lib/time.ts";
import { Button } from "../ui/button.tsx";
import { Callout } from "../ui/callout.tsx";
import { Input, Select } from "../ui/field.tsx";
import { Panel } from "../ui/panel.tsx";
import { Segmented } from "../ui/segmented.tsx";
import { Skeleton } from "../ui/skeleton.tsx";

const KIND: Record<string, string> = {
  refs: "Branch",
  issue: "Issue",
  pull: "Pull request",
  comment: "Comment",
  review: "Review",
  review_comment: "Review comment",
  label: "Label",
  check_run: "Check run",
  status: "Commit status",
  release: "Release",
  reconcile: "Sync",
  sync: "Sync",
  job: "Sync",
};

const SHOW = {
  all: { label: "All", query: {} },
  ghost: { label: "To Ghost", query: { direction: "ghost" } },
  github: { label: "To GitHub", query: { direction: "github" } },
  problems: { label: "Problems", query: { problems: "true" } },
} as const;
type Show = keyof typeof SHOW;

const TYPES: [kinds: string, label: string][] = [
  ["", "Everything"],
  ["refs", "Branches and tags"],
  ["pull", "Pull requests"],
  ["issue", "Issues"],
  ["comment", "Comments"],
  ["review,review_comment", "Reviews"],
  ["check_run,status", "Checks and statuses"],
  ["label", "Labels"],
  ["release", "Releases"],
  ["sync,reconcile,job", "The sync itself"],
];

/** New entries appear by themselves only while the newest page is all that is shown, so older ones being read stay put. */
const REFRESH_MS = 10_000;
const TYPING_MS = 300;

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** The sync's whole log, newest first and grouped by day: what synced which way, and what was skipped and why. Older pages load when asked for. */
export function ActivityList({ syncId }: { syncId: string }) {
  const [show, setShow] = useState<Show>("all");
  const [kinds, setKinds] = useState("");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const queryClient = useQueryClient();
  const queryKey = ["activity", syncId, show, kinds, search];
  const log = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) =>
      api<ActivityPage>(
        `/api/syncs/${syncId}/activity?${new URLSearchParams({
          ...SHOW[show].query,
          ...(kinds && { kinds }),
          ...(search && { search }),
          ...(pageParam && { before: String(pageParam) }),
        })}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (page) => page.next,
    refetchInterval: (query) =>
      (query.state.data?.pages.length ?? 0) > 1 ? false : REFRESH_MS,
    refetchOnWindowFocus: (query) => (query.state.data?.pages.length ?? 0) <= 1,
    placeholderData: keepPreviousData,
  });

  const days = new Map<string, Activity[]>();
  for (const entry of log.data?.pages.flatMap((page) => page.entries) ?? []) {
    const day = days.get(dayOf(entry.at));
    if (day) day.push(entry);
    else days.set(dayOf(entry.at), [entry]);
  }
  /** Drops the older pages, which starts the refreshing again. */
  const showLatest = () => {
    queryClient.setQueryData<InfiniteData<ActivityPage, number>>(
      queryKey,
      (data) =>
        data && {
          pages: data.pages.slice(0, 1),
          pageParams: data.pageParams.slice(0, 1),
        },
    );
    return queryClient.invalidateQueries({ queryKey });
  };
  const narrowed = show !== "all" || kinds !== "" || search !== "";

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold tracking-tight">Activity</h2>
        <Segmented
          label="Show"
          value={show}
          onChange={setShow}
          options={(Object.keys(SHOW) as Show[]).map((key) => ({
            value: key,
            label: SHOW[key].label,
          }))}
        />
      </div>
      {(log.data?.pages.length ?? 0) > 1 && (
        <div className="sticky top-16 z-10 flex justify-center">
          <Button variant="secondary" onClick={showLatest}>
            Back to latest
          </Button>
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="search"
          aria-label="Search the log"
          placeholder="Search, such as #42 or a branch name"
          maxLength={200}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <Select
          aria-label="Type"
          className="sm:w-52"
          value={kinds}
          onChange={(event) => setKinds(event.target.value)}
        >
          {TYPES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      {log.error && (
        <Callout tone="danger" title="The log could not be loaded">
          {log.error.message}
        </Callout>
      )}
      {log.isPending ? (
        <Skeleton className="h-72 w-full" />
      ) : days.size === 0 ? (
        !log.error && (
          <Panel className="px-6 py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
            {narrowed
              ? "Nothing in the log matches."
              : "Nothing yet. Pushes, copies and anything skipped show up here as they happen."}
          </Panel>
        )
      ) : (
        <Panel
          className={`overflow-hidden transition-opacity ${log.isPlaceholderData ? "opacity-60" : ""}`}
        >
          {[...days].map(([day, entries]) => (
            <div key={day}>
              <h3 className="border-y border-zinc-200 bg-zinc-50 px-4 py-1.5 text-xs font-medium text-zinc-500 first:border-t-0 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                {day}
              </h3>
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {entries.map((entry) => (
                  <ActivityEntry key={entry.id} entry={entry} />
                ))}
              </ul>
            </div>
          ))}
        </Panel>
      )}
      {log.hasNextPage && (
        <Button
          variant="secondary"
          className="self-center"
          disabled={log.isFetchingNextPage}
          onClick={() => log.fetchNextPage()}
        >
          {log.isFetchingNextPage ? "Loading…" : "Load older"}
        </Button>
      )}
    </section>
  );
}

/** A problem shows the first line of its reason, and the rest when opened. */
function ActivityEntry({ entry }: { entry: Activity }) {
  const [reason = "", ...rest] = entry.error?.split("\n") ?? [];
  return (
    <li className="flex gap-3 px-4 py-3">
      <span
        aria-hidden
        className={`mt-1.5 size-1.5 shrink-0 rounded-full ${entry.error ? "bg-red-500" : "bg-emerald-500"}`}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm break-words">{entry.summary}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {KIND[entry.kind] ?? entry.kind}
          {entry.direction && ` · to ${HOST[entry.direction]}`}
        </p>
        {entry.error && (
          <details className="group mt-1 text-xs text-red-600 dark:text-red-400">
            <summary className="cursor-pointer truncate font-mono group-open:break-words group-open:whitespace-normal">
              {reason}
            </summary>
            {rest.length > 0 && (
              <pre className="mt-1 font-mono break-words whitespace-pre-wrap">
                {rest.join("\n")}
              </pre>
            )}
          </details>
        )}
      </div>
      <time
        dateTime={entry.at}
        title={exactTime(entry.at)}
        className="shrink-0 text-xs text-zinc-400 tabular-nums"
      >
        {clock.format(new Date(entry.at))}
      </time>
    </li>
  );
}
