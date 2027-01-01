import { parseIssueSearch } from "@ghost/issue-search";
import { atLeast } from "@ghost/permissions";
import { MessageSquare, PlusIcon, TagsIcon } from "lucide-react";
import { redirect } from "next/navigation";

import { Link } from "@/components/link";
import { CursorPagination } from "@/components/cursor-pagination";
import { FromNowHoverCard } from "@/components/from-now-card";
import { LabelBadge } from "@/components/issues/label-badge";
import { PinnedThreads } from "@/components/issues/pinned-threads";
import { ThreadStateIcon } from "@/components/thread-state";
import { SearchNotice } from "@/components/threads/search-notice";
import { ThreadFilters } from "@/components/threads/thread-filters";
import { ThreadQueryProvider } from "@/components/threads/thread-query";
import { ThreadSearchBox } from "@/components/threads/thread-search-box";
import { Button } from "@/components/ui/button";
import { UserLink } from "@/components/users/user-link";
import {
  createServerClient,
  getServerSession,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import {
  DEFAULT_THREAD_QUERY,
  threadFilters,
  threadListHref,
  withLabel,
} from "@/lib/thread-search";

const PAGE_SIZE = 20;

export default async function IssuesPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/issues">) {
  const { username, repo } = await params;
  const { q, cursor } = await searchParams;
  const query =
    (typeof q === "string" && q.trim()) || DEFAULT_THREAD_QUERY.issues;
  const pageCursor = typeof cursor === "string" ? cursor : undefined;
  const search = parseIssueSearch(query);
  if (search.isPullRequest)
    redirect(threadListHref({ username, repo }, "pulls", query));

  const client = await createServerClient();
  const [issues, allLabels, pinned, role, session] = await Promise.all([
    client.GET("/api/repositories/{username}/{repo}/issues", {
      params: {
        path: { username, repo },
        query: {
          ...threadFilters(search),
          state: search.state,
          limit: PAGE_SIZE,
          cursor: pageCursor,
        },
      },
    }),
    client.GET("/api/repositories/{username}/{repo}/labels", {
      params: { path: { username, repo } },
    }),
    // Pins head the list as it opens, not a search of it or a later page.
    query === DEFAULT_THREAD_QUERY.issues && !pageCursor
      ? client.GET("/api/repositories/{username}/{repo}/issues/pinned", {
          params: { path: { username, repo } },
        })
      : null,
    getViewerRole(username, repo),
    getServerSession(),
  ]);

  notFoundIfHidden(issues.response);
  if (!issues.data) {
    throw new Error(`Failed to list issues of ${username}/${repo}`);
  }

  const base = `/${username}/${repo}/issues`;
  const labels = allLabels.data?.labels ?? [];

  return (
    <ThreadQueryProvider
      username={username}
      repo={repo}
      kind="issues"
      query={query}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <ThreadSearchBox labels={labels} />
          <Button variant="outline" asChild>
            <Link href={`/${username}/${repo}/labels`}>
              <TagsIcon data-icon="inline-start" />
              Labels
            </Link>
          </Button>
          <Button asChild>
            <Link href={`${base}/new`}>
              <PlusIcon data-icon="inline-start" />
              New issue
            </Link>
          </Button>
        </div>

        <SearchNotice
          query={query}
          search={search}
          kind="issues"
          username={username}
          repo={repo}
        />

        <PinnedThreads
          username={username}
          repo={repo}
          pinned={pinned?.data?.pinned ?? []}
          isPullRequest={false}
          canPin={atLeast(role, "write")}
        />

        <div className="overflow-hidden rounded-lg border">
          <ThreadFilters
            viewer={session?.user.username ?? undefined}
            labels={labels}
            counts={{
              open: issues.data.openCount,
              closed: issues.data.closedCount,
            }}
          />
          {issues.data.issues.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">
              {query === DEFAULT_THREAD_QUERY.issues
                ? "There are no open issues."
                : "No issues match this search."}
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
                        <Link
                          key={label.id}
                          href={threadListHref(
                            { username, repo },
                            "issues",
                            withLabel(query, label.name),
                          )}
                        >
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
          params={{ q: typeof q === "string" ? q : undefined }}
          cursor={pageCursor}
          nextCursor={issues.data.nextCursor}
        />
      </div>
    </ThreadQueryProvider>
  );
}
