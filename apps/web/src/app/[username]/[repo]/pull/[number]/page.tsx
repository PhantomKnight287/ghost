import type { Metadata } from "next";
import { UserLink } from "@/components/users/user-link";
import { DiffsProvider } from "@/components/diffs/diffs-provider";
import { CommentBox } from "@/components/issues/comments";
import { EditableField } from "@/components/issues/editable-field";
import { Timeline } from "@/components/issues/timeline";
import {
  createServerClient,
  getServerSession,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import { pageLinks } from "@/lib/agent-pages";
import { atLeast } from "@ghost/permissions";

import { reviewerRows } from "@/components/pull-requests/common";

import { MergePanel } from "./merge-panel";
import { ReviewerEditor } from "./reviewer-editor";
import { StackPanel } from "./stack-panel";
import { StackWith } from "./stack-with";

export async function generateMetadata({
  params,
}: PageProps<"/[username]/[repo]/pull/[number]">): Promise<Metadata> {
  const { username, repo, number } = await params;
  return pageLinks(`/${username}/${repo}/pull/${number}`);
}

export default async function PullRequestPage({
  params,
}: PageProps<"/[username]/[repo]/pull/[number]">) {
  const { username, repo, number } = await params;

  const [session, client, role] = await Promise.all([
    getServerSession(),
    createServerClient(),
    getViewerRole(username, repo),
  ]);

  const path = { username, repo, number: Number(number) };
  const [pull, timeline, requested, requirements, outdated] = await Promise.all(
    [
      client.GET("/api/repositories/{username}/{repo}/pulls/{number}", {
        params: { path },
      }),
      client.GET(
        "/api/repositories/{username}/{repo}/issues/{number}/timeline",
        {
          params: { path },
        },
      ),
      client.GET(
        "/api/repositories/{username}/{repo}/pulls/{number}/requested-reviewers",
        { params: { path } },
      ),
      // Only someone who can merge sees the requirements; a closed request answers with an error and shows none.
      session && atLeast(role, "write")
        ? client.GET(
            "/api/repositories/{username}/{repo}/pulls/{number}/merge-requirements",
            { params: { path } },
          )
        : null,
      client.GET(
        "/api/repositories/{username}/{repo}/pulls/{number}/outdated-threads",
        { params: { path } },
      ),
    ],
  );

  notFoundIfHidden(pull.response);
  if (!pull.data) throw new Error(`Failed to load pull request #${number}`);

  // The stack this request is in, and the open requests that could go on top of the stack, or of this request when it is in none.
  const stack = pull.data.stack
    ? await client.GET("/api/repositories/{username}/{repo}/stacks/{number}", {
        params: { path: { username, repo, number: pull.data.stack.number } },
      })
    : null;
  const top = stack?.data?.entries.at(-1)?.headRef ?? pull.data.head.ref;
  const canStack =
    atLeast(role, "write") &&
    pull.data.state === "open" &&
    (stack ? Boolean(stack.data?.open) : true);
  const candidates = canStack
    ? await client
        .GET("/api/repositories/{username}/{repo}/pulls", {
          params: {
            path: { username, repo },
            query: { state: "open", limit: 100 },
          },
        })
        .then(({ data }) =>
          (data?.pullRequests ?? [])
            .filter(
              (candidate) =>
                candidate.stack === null &&
                candidate.number !== pull.data.number &&
                candidate.base.ref === top,
            )
            .map(({ number, title }) => ({ number, title })),
        )
    : [];

  const viewer = session?.user.username;
  // Server-computed: the author, or whoever can write to the base repository.
  const canEdit = pull.data.viewerCanEdit;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="flex min-w-0 flex-col gap-4">
        <EditableField
          username={username}
          repo={repo}
          number={Number(number)}
          noun="pull request"
          field="body"
          value={pull.data.body ?? ""}
          canEdit={canEdit}
          header={
            <>
              <UserLink
                username={pull.data.authorUsername}
                image={pull.data.authorImage}
                avatar="sm"
              />
              commented
            </>
          }
        />

        <DiffsProvider>
          <Timeline
            username={username}
            repo={repo}
            number={Number(number)}
            viewer={viewer}
            canModerate={atLeast(role, "write")}
            canResolve={
              atLeast(role, "write") || viewer === pull.data.authorUsername
            }
            items={timeline.data?.timeline ?? []}
            noun="pull request"
            outdatedThreads={outdated.data?.ids}
          />
        </DiffsProvider>

        <MergePanel
          username={username}
          repo={repo}
          number={Number(number)}
          state={pull.data.state}
          mergeable={pull.data.mergeable}
          conflicts={pull.data.conflicts}
          canMerge={atLeast(role, "write")}
          isAuthor={viewer === pull.data.authorUsername}
          mergeCommitSha={pull.data.mergeCommitSha}
          squash={pull.data.squash}
          draft={pull.data.draft}
          reviewers={pull.data.reviewers}
          pullRefsBlocked={pull.data.pullRefsBlocked}
          checks={pull.data.checks}
          requirements={requirements?.data ?? null}
          baseRef={pull.data.base.ref}
          headRef={pull.data.head.ref}
        />

        <CommentBox
          username={username}
          repo={repo}
          number={Number(number)}
          signedIn={Boolean(viewer)}
        />
      </div>

      <aside className="flex flex-col gap-4">
        {stack?.data && (
          <StackPanel
            username={username}
            repo={repo}
            current={Number(number)}
            stack={stack.data}
            canWrite={atLeast(role, "write")}
            candidates={candidates}
          />
        )}
        {!pull.data.stack && (
          <StackWith
            username={username}
            repo={repo}
            number={Number(number)}
            candidates={candidates}
          />
        )}
        <ReviewerEditor
          username={username}
          repo={repo}
          number={Number(number)}
          rows={reviewerRows({
            requested: requested.data?.users ?? [],
            verdicts: pull.data.reviewers,
            timeline: timeline.data?.timeline ?? [],
            author: pull.data.authorUsername,
          })}
          teams={requested.data?.teams ?? []}
          canEdit={pull.data.state === "open" && atLeast(role, "triage")}
        />
      </aside>
    </div>
  );
}
