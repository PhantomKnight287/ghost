"use client";

import { parseIssueSearch } from "@ghost/issue-search";

import { Link } from "@/components/link";
import { ChoiceMenu } from "@/components/filters/choice-menu";
import { FilterFold } from "@/components/filters/filter-fold";
import { FilterMenu } from "@/components/filters/filter-menu";
import { LabelOptions } from "@/components/threads/label-options";
import { PersonOptions } from "@/components/threads/person-options";
import { useThreadQuery } from "@/components/threads/thread-query";
import { buttonVariants } from "@/components/ui/button";
import {
  chosen,
  REVIEW_OPTIONS,
  setFilter,
  SORT_OPTIONS,
  threadListHref,
  toggleChoice,
  toggleLabel,
} from "@/lib/thread-search";
import { cn } from "@/lib/utils";

/** The header of an issue or pull request list: its states with their counts, and a menu for each filter. Every choice is written into the query the search box shows. */
export function ThreadFilters({
  viewer,
  labels,
  counts,
}: {
  viewer: string | undefined;
  labels: { name: string; color: string; description?: string | null }[];
  counts: { open: number; closed: number; merged?: number };
}) {
  const { username, repo, kind, query, isPending, show } = useThreadQuery();
  const search = parseIssueSearch(query);
  const state = search.merged ? "merged" : search.state;
  const { by, direction } = search.sort ?? { by: "created", direction: "desc" };
  const sort = `sort:${by}-${direction}`;

  return (
    <div
      aria-busy={isPending}
      className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-muted/40 px-2 py-1.5"
    >
      <nav aria-label="State" className="flex gap-1">
        {(
          [
            ["open", "Open", "state:open", counts.open],
            ["closed", "Closed", "state:closed", counts.closed],
            ["merged", "Merged", "is:merged", counts.merged],
          ] as const
        ).map(
          ([value, label, token, count]) =>
            count !== undefined && (
              <Link
                key={value}
                href={threadListHref(
                  { username, repo },
                  kind,
                  state === value ? query : setFilter(query, "state", token),
                )}
                aria-current={state === value ? "page" : undefined}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "text-muted-foreground aria-[current=page]:text-foreground",
                )}
              >
                {label}
                <span className="tabular-nums">{count}</span>
              </Link>
            ),
        )}
      </nav>

      <FilterFold
        active={
          (["author", "assignee", "review"] as const).filter(
            (filter) => chosen(query, filter) !== null,
          ).length + search.labels.length
        }
      >
        {(["author", "assignee"] as const).map((filter) => (
          <FilterMenu
            key={filter}
            label={filter === "author" ? "Author" : "Assignee"}
            isOn={chosen(query, filter) !== null}
          >
            {(close) => (
              <PersonOptions
                username={username}
                repo={repo}
                viewer={viewer}
                filter={filter}
                chosen={chosen(query, filter)}
                onChoose={(token) => {
                  close();
                  show(toggleChoice(query, filter, token));
                }}
              />
            )}
          </FilterMenu>
        ))}
        <FilterMenu label="Label" isOn={search.labels.length > 0}>
          {() => (
            <LabelOptions
              labels={labels}
              selected={search.labels.map((name) => name.toLowerCase())}
              onToggle={(name) => show(toggleLabel(query, name))}
            />
          )}
        </FilterMenu>
        {kind === "pulls" && (
          <ChoiceMenu
            label="Reviews"
            isOn={chosen(query, "review") !== null}
            options={REVIEW_OPTIONS.filter(
              ({ text }) => viewer || !text.endsWith("@me"),
            )}
            chosen={chosen(query, "review")}
            onChoose={(token) => show(toggleChoice(query, "review", token))}
          />
        )}
        <ChoiceMenu
          label={
            SORT_OPTIONS.find(({ text }) => text === sort)?.label ?? "Sort"
          }
          isOn={false}
          options={SORT_OPTIONS}
          chosen={sort}
          onChoose={(token) =>
            show(
              setFilter(
                query,
                "sort",
                token === "sort:created-desc" ? null : token,
              ),
            )
          }
        />
      </FilterFold>
    </div>
  );
}
