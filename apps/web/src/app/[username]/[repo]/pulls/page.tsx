import { parseIssueSearch } from "@ghost/issue-search";
import { atLeast } from "@ghost/permissions";
import { GitPullRequest, MessageSquare } from "lucide-react";
import { redirect } from "next/navigation";

import { Link } from "@/components/link";
import { CursorPagination } from "@/components/cursor-pagination";
import { FromNowHoverCard } from "@/components/from-now-card";
import { LabelBadge } from "@/components/issues/label-badge";
import { PinnedThreads } from "@/components/issues/pinned-threads";
import { branchLabel } from "@/components/pull-requests/common";
import { StackBadge } from "@/components/pull-requests/stack-badge";
import { ThreadStateIcon } from "@/components/thread-state";
import { SearchNotice } from "@/components/threads/search-notice";
import { ThreadFilters } from "@/components/threads/thread-filters";
import { ThreadQueryProvider } from "@/components/threads/thread-query";
import { ThreadSearchBox } from "@/components/threads/thread-search-box";
import { Badge } from "@/components/ui/badge";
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

export default async function PullRequestsPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/pulls">) {
  const { username, repo } = await params;
  const { q, cursor } = await searchParams;
  const query =
    (typeof q === "string" && q.trim()) || DEFAULT_THREAD_QUERY.pulls;
  const pageCursor = typeof cursor === "string" ? cursor : undefined;
  const search = parseIssueSearch(query);
  if (search.isPullRequest === false)
    redirect(threadListHref({ username, repo }, "issues", query));
  const wanted = search.reviewRequested;

  const client = await createServerClient();
  const [pulls, allLabels, pinned, role, session] = await Promise.all([
    client.GET("/api/repositories/{username}/{repo}/pulls", {
      params: {
        path: { username, repo },
        query: {
          ...threadFilters(search),
          state: search.merged ? "merged" : search.state,
          // GitHub counts a merged request as closed unless `is:unmerged` says otherwise.
          includeMerged: search.merged !== false,
          limit: PAGE_SIZE,
          cursor: pageCursor,
          review: search.review ?? undefined,
          reviewRequested:
            wanted && "login" in wanted && !wanted.direct
              ? wanted.login
              : undefined,
        },
      },
    }),
    client.GET("/api/repositories/{username}/{repo}/labels", {
      params: { path: { username, repo } },
    }),
    // Pins head the list as it opens, not a filtered one or a later page.
    query === DEFAULT_THREAD_QUERY.pulls && !pageCursor
      ? client.GET("/api/repositories/{username}/{repo}/issues/pinned", {
          params: { path: { username, repo }, query: { pullRequests: true } },
        })
      : null,
    getViewerRole(username, repo),
    getServerSession(),
  ]);

  notFoundIfHidden(pulls.response);
  if (!pulls.data) {
    throw new Error(`Failed to list pull requests of ${username}/${repo}`);
  }

  const base = `/${username}/${repo}/pulls`;
  const labels = allLabels.data?.labels ?? [];

  return (
    <ThreadQueryProvider
      username={username}
      repo={repo}
      kind="pulls"
      query={query}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <ThreadSearchBox labels={labels} />
          <Button asChild>
            <Link href={`${base}/new`}>
              <GitPullRequest data-icon="inline-start" />
              New pull request
            </Link>
          </Button>
        </div>

        <SearchNotice
          query={query}
          search={search}
          kind="pulls"
          username={username}
          repo={repo}
        />

        <PinnedThreads
          username={username}
          repo={repo}
          pinned={pinned?.data?.pinned ?? []}
          isPullRequest
          canPin={atLeast(role, "write")}
        />

        <div className="overflow-hidden rounded-lg border">
          <ThreadFilters
            viewer={session?.user.username ?? undefined}
            labels={labels}
            counts={{
              open: pulls.data.openCount,
              closed: pulls.data.closedCount,
              merged: pulls.data.mergedCount,
            }}
          />
          {pulls.data.pullRequests.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">
              {query === DEFAULT_THREAD_QUERY.pulls
                ? "There are no open pull requests."
                : "No pull requests match this search."}
            </p>
          ) : (
            <ul className="divide-y">
              {pulls.data.pullRequests.map((pull) => {
                return (
                  <li
                    key={pull.id}
                    className="flex items-start gap-3 px-4 py-3 text-sm hover:bg-muted/40"
                  >
                    <ThreadStateIcon
                      isPullRequest
                      state={pull.state}
                      className="mt-0.5"
                    />

                    <div className="min-w-0 flex-1">
                      <Link
                        href={`/${username}/${repo}/pull/${pull.number}`}
                        className="font-medium hover:underline"
                      >
                        {pull.title}
                      </Link>
                      <StackBadge stack={pull.stack} />
                      {pull.draft && pull.state === "open" && (
                        <Badge variant="outline" className="ml-2 rounded-full">
                          Draft
                        </Badge>
                      )}
                      {pull.labels.map((label) => (
                        <Link
                          key={label.id}
                          href={threadListHref(
                            { username, repo },
                            "pulls",
                            withLabel(query, label.name),
                          )}
                          className="ml-2"
                        >
                          <LabelBadge label={label} />
                        </Link>
                      ))}
                      <p className="truncate text-xs text-muted-foreground">
                        #{pull.number} opened{" "}
                        <FromNowHoverCard date={pull.createdAt} /> by{" "}
                        <UserLink
                          username={pull.authorUsername}
                          name={pull.authorName}
                          className="font-normal text-muted-foreground"
                        />
                      </p>
                    </div>

                    <code className="hidden shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground sm:block">
                      {branchLabel(pull.head, pull.base)}
                      {" → "}
                      {pull.base.ref}
                    </code>

                    {pull.commentCount > 0 && (
                      <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                        <MessageSquare className="size-3.5" />
                        <span className="tabular-nums">
                          {pull.commentCount}
                        </span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <CursorPagination
          pathname={base}
          params={{ q: typeof q === "string" ? q : undefined }}
          cursor={pageCursor}
          nextCursor={pulls.data.nextCursor}
        />
      </div>
    </ThreadQueryProvider>
  );
}
