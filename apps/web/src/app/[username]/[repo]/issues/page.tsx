import {
  CircleCheck,
  CircleDot,
  MessageSquare,
  PlusIcon,
  TagsIcon,
} from "lucide-react";
import Link from "next/link";

import { UserLink } from "@/components/users/user-link";
import { FromNowHoverCard } from "@/components/from-now-card";
import { issueFilters, issueSorts } from "@/components/issues/common";
import { LabelBadge } from "@/components/issues/label-badge";
import { LabelFilter } from "@/components/issues/label-filter";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createServerClient, notFoundIfHidden } from "@/lib/api/server";
import { cn } from "@/lib/utils";
import { CursorPagination } from "@/components/cursor-pagination";
import { ThreadStateIcon } from "@/components/thread-state";

const PAGE_SIZE = 20;

function stringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export default async function IssuesPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/issues">) {
  const { username, repo } = await params;
  const query = await searchParams;

  const filter = issueFilters.find((value) => value === query.state) ?? "open";
  const sort = issueSorts.find((value) => value === query.sort) ?? "created";
  const direction = query.direction === "asc" ? "asc" : "desc";
  const q = stringParam(query.q);
  const labels = stringParam(query.labels);
  const assignee = stringParam(query.assignee);
  const author = stringParam(query.author);
  const cursor = stringParam(query.cursor);

  const client = await createServerClient();
  const [issues, allLabels] = await Promise.all([
    client.GET("/api/repositories/{username}/{repo}/issues", {
      params: {
        path: { username, repo },
        query: {
          state: filter,
          limit: PAGE_SIZE,
          cursor,
          q,
          labels,
          assignee,
          author,
          sort,
          direction,
        },
      },
    }),
    client.GET("/api/repositories/{username}/{repo}/labels", {
      params: { path: { username, repo } },
    }),
  ]);

  notFoundIfHidden(issues.response);
  if (!issues.data) {
    throw new Error(`Failed to list issues of ${username}/${repo}`);
  }

  const base = `/${username}/${repo}/issues`;

  const current: Record<string, string | undefined> = {
    state: filter === "open" ? undefined : filter,
    q,
    labels,
    assignee,
    author,
    sort: sort === "created" ? undefined : sort,
    direction: direction === "desc" ? undefined : direction,
  };

  function href(next: Record<string, string | undefined>) {
    const merged: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...current, ...next })) {
      if (value !== undefined) merged[key] = value;
    }
    const params = new URLSearchParams(merged);
    const suffix = params.size > 0 ? `?${params}` : "";
    return `${base}${suffix}`;
  }

  const repoLabels = allLabels.data?.labels ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1">
          <Link
            href={href({ state: undefined })}
            className={cn(
              buttonVariants({
                variant: filter === "open" ? "secondary" : "ghost",
                size: "sm",
              }),
            )}
          >
            <CircleDot data-icon="inline-start" />
            Open
            <span className="ml-1 tabular-nums">{issues.data.openCount}</span>
          </Link>
          <Link
            href={href({ state: "closed" })}
            className={cn(
              buttonVariants({
                variant: filter === "closed" ? "secondary" : "ghost",
                size: "sm",
              }),
            )}
          >
            <CircleCheck data-icon="inline-start" />
            Closed
            <span className="ml-1 tabular-nums">{issues.data.closedCount}</span>
          </Link>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="ghost" asChild>
            <Link href={`/${username}/${repo}/labels`}>
              <TagsIcon data-icon="inline-start" />
              Labels
            </Link>
          </Button>
          <Button size="sm" asChild>
            <Link href={`${base}/new`}>
              <PlusIcon data-icon="inline-start" />
              New issue
            </Link>
          </Button>
        </div>
      </div>

      <form action={base} className="flex flex-wrap items-center gap-2">
        <Input
          name="q"
          defaultValue={q ?? ""}
          placeholder="Search title and body…"
          autoComplete="off"
          className="min-w-0 basis-full sm:max-w-xs sm:flex-1 sm:basis-0"
        />
        {filter !== "open" && (
          <input type="hidden" name="state" value={filter} />
        )}
        {assignee && <input type="hidden" name="assignee" value={assignee} />}
        {author && <input type="hidden" name="author" value={author} />}
        {labels && <input type="hidden" name="labels" value={labels} />}
        <Select name="sort" defaultValue={sort}>
          <SelectTrigger className="w-[150px]">
            <SelectValue placeholder="Sort by" />
          </SelectTrigger>
          <SelectContent>
            {issueSorts.map((option) => (
              <SelectItem key={option} value={option}>
                <span className="capitalize">Sort: {option}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" variant="outline" size="sm">
          Search
        </Button>
        {(q || labels || assignee || author) && (
          <Link
            href={href({
              q: undefined,
              labels: undefined,
              assignee: undefined,
              author: undefined,
            })}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Clear
          </Link>
        )}
      </form>

      {(repoLabels.length > 0 || labels) && <LabelFilter labels={repoLabels} />}

      <div className="overflow-hidden rounded-lg border">
        {issues.data.issues.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {q || labels || assignee || author
              ? "No issues match this search."
              : filter === "all"
                ? "This repository has no issues yet."
                : `There are no ${filter} issues.`}
          </p>
        ) : (
          <ul className="divide-y">
            {issues.data.issues.map((issue) => (
              <li
                key={issue.id}
                className="flex items-start gap-3 px-4 py-3 text-sm hover:bg-muted/40"
              >
                <ThreadStateIcon
                  isPullRequest={false}
                  state={issue.state}
                  className="mt-0.5"
                />

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Link
                      href={`${base}/${issue.number}`}
                      className="font-medium hover:underline"
                    >
                      {issue.title}
                    </Link>
                    {issue.labels.map((label) => (
                      <Link key={label.id} href={href({ labels: label.name })}>
                        <LabelBadge label={label} />
                      </Link>
                    ))}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    #{issue.number} opened{" "}
                    <FromNowHoverCard date={issue.createdAt} /> by{" "}
                    <UserLink
                      username={issue.authorUsername}
                      name={issue.authorName}
                      className="font-normal text-muted-foreground"
                    />
                    {issue.assignedUsers.length > 0 &&
                      ` · assigned to ${issue.assignedUsers.map(({ name }) => name).join(", ")}`}
                  </p>
                </div>

                {issue.commentCount > 0 && (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                    <MessageSquare className="size-3.5" />
                    <span className="tabular-nums">{issue.commentCount}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <CursorPagination
        pathname={base}
        params={current}
        cursor={cursor}
        nextCursor={issues.data.nextCursor}
      />
    </div>
  );
}
