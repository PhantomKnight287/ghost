import type { Metadata } from "next";
import { Suspense } from "react";

import { UserLink } from "@/components/users/user-link";
import { FromNowHoverCard } from "@/components/from-now-card";
import { EditableField } from "@/components/issues/editable-field";
import { CheckoutPopover } from "./checkout-popover";
import { branchLabel } from "@/components/pull-requests/common";
import {
  ThreadSubscription,
  ThreadSubscriptionSkeleton,
} from "@/components/notifications/thread-subscription";
import { Badge } from "@/components/ui/badge";
import { atLeast } from "@ghost/permissions";
import { SectionBoundary } from "@/components/section-boundary";
import {
  createServerClient,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import { cn } from "@/lib/utils";

import { PullRequestNav } from "./pull-request-nav";
import { StackStrip } from "./stack-strip";
import { threadStateStyle } from "@/components/thread-state";

export async function generateMetadata({
  params,
}: LayoutProps<"/[username]/[repo]/pull/[number]">): Promise<Metadata> {
  const { username, repo, number } = await params;
  const client = await createServerClient();
  const { data } = await client.GET(
    "/api/repositories/{username}/{repo}/pulls/{number}",
    { params: { path: { username, repo, number: Number(number) } } },
  );

  const title = data
    ? `${data.title} · Pull request #${data.number} · ${username}/${repo}`
    : `Pull request #${number} · ${username}/${repo}`;

  return { title, openGraph: { title } };
}

export default async function PullRequestLayout({
  params,
  children,
}: LayoutProps<"/[username]/[repo]/pull/[number]">) {
  const { username, repo, number } = await params;

  const [client, role] = await Promise.all([
    createServerClient(),
    getViewerRole(username, repo),
  ]);
  const pull = await client.GET(
    "/api/repositories/{username}/{repo}/pulls/{number}",
    { params: { path: { username, repo, number: Number(number) } } },
  );

  notFoundIfHidden(pull.response);
  if (!pull.data) {
    throw new Error(`Failed to load pull request #${number}`);
  }

  const stack = pull.data.stack
    ? await client.GET("/api/repositories/{username}/{repo}/stacks/{number}", {
        params: { path: { username, repo, number: pull.data.stack.number } },
      })
    : null;

  const { state, base, head } = pull.data;
  // Server-computed: the author, or whoever can write to the base repository.
  const canEdit = pull.data.viewerCanEdit;
  const { Icon, badge } = threadStateStyle(true, state);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <EditableField
          username={username}
          repo={repo}
          number={pull.data.number}
          noun="pull request"
          field="title"
          value={pull.data.title}
          canEdit={canEdit}
        >
          <h1 className="text-xl font-semibold">
            {pull.data.title}{" "}
            <span className="font-normal text-muted-foreground">
              #{pull.data.number}
            </span>
          </h1>
        </EditableField>

        {/* On a phone the state and the buttons share a row with the sentence under it; wider, the sentence sits between them. */}
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground sm:flex-nowrap">
          <div className="flex shrink-0 items-center gap-2">
            <Badge className={cn("gap-1.5 rounded-full capitalize", badge)}>
              <Icon className="size-3.5" />
              {state}
            </Badge>
            {pull.data.draft && state === "open" && (
              <Badge variant="outline" className="rounded-full">
                Draft
              </Badge>
            )}
          </div>

          <p className="min-w-0 leading-6 max-sm:order-last max-sm:basis-full sm:flex-1">
            <UserLink
              username={pull.data.authorUsername}
              name={pull.data.authorName}
              image={pull.data.authorImage}
              avatar="xs"
              className="align-middle"
            />{" "}
            {state === "merged"
              ? "had"
              : state === "open"
                ? "wants to merge"
                : "wanted to merge"}{" "}
            {pull.data.commitCount} commit
            {pull.data.commitCount === 1 ? "" : "s"}{" "}
            {state === "merged" && "merged "}into{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs wrap-anywhere">
              {branchLabel(base, head)}
            </code>{" "}
            from{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs wrap-anywhere">
              {branchLabel(head, base)}
            </code>{" "}
            · opened <FromNowHoverCard date={pull.data.createdAt} />
          </p>

          <div className="flex shrink-0 items-center gap-2 max-sm:ml-auto">
            <CheckoutPopover
              username={username}
              repo={repo}
              number={pull.data.number}
            />
            <SectionBoundary name="your subscription">
              <Suspense fallback={<ThreadSubscriptionSkeleton />}>
                <ThreadSubscription
                  username={username}
                  repo={repo}
                  number={Number(number)}
                />
              </Suspense>
            </SectionBoundary>
          </div>
        </div>
      </div>

      {stack?.data && (
        <StackStrip
          username={username}
          repo={repo}
          current={pull.data.number}
          stack={stack.data}
          canManage={atLeast(role, "write")}
        />
      )}

      {head.username === null && state === "closed" && (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          The repository this pull request came from was deleted, and its
          changes with it.
        </p>
      )}

      <PullRequestNav
        base={`/${username}/${repo}/pull/${pull.data.number}`}
        commitCount={pull.data.commitCount}
        changedFiles={pull.data.changedFiles}
        additions={pull.data.additions}
        deletions={pull.data.deletions}
      />

      {children}
    </div>
  );
}
