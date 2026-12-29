import type { Metadata } from "next";
import { ReferencedThreads } from "@/components/referenced-threads";
import { timelineTexts } from "@/components/issues/common";
import { PinButton } from "@/components/issues/pin-button";
import { UserLink } from "@/components/users/user-link";
import { DiffsProvider } from "@/components/diffs/diffs-provider";
import { CommentBox } from "@/components/issues/comments";
import { EditHistory } from "@/components/issues/edit-history";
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

import {
  canAddToStack,
  reviewerRows,
  stackCandidates,
} from "@/components/pull-requests/common";

import { MergePanel } from "./merge-panel";
import { ReviewerEditor } from "./reviewer-editor";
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
  const [pull, timeline, requested, requirements, outdated, pinned] =
    await Promise.all([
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
      atLeast(role, "write")
        ? client.GET("/api/repositories/{username}/{repo}/issues/pinned", {
            params: { path: { username, repo }, query: { pullRequests: true } },
          })
        : null,
    ]);

  notFoundIfHidden(pull.response);
  if (!pull.data) throw new Error(`Failed to load pull request #${number}`);

  // The open requests that could go on top of this one, to start a stack from it; a stack's own menu reads its candidates when opened.
  const candidates =
    !pull.data.stack &&
    canAddToStack({
      canWrite: atLeast(role, "write"),
      stackOpen: null,
      state: pull.data.state,
    })
      ? await client
          .GET("/api/repositories/{username}/{repo}/pulls", {
            params: {
              path: { username, repo },
              query: { state: "open", limit: 100 },
            },
          })
          .then(({ data }) =>
            stackCandidates(data?.pullRequests ?? [], {
              top: pull.data.head.ref,
              stackBase: null,
              current: pull.data,
            }),
          )
      : [];

  const viewer = session?.user.username;
  // Server-computed: the author, or whoever can write to the base repository.
  const canEdit = pull.data.viewerCanEdit;

  return (
    <ReferencedThreads
      repository={{ username, repo }}
      texts={[pull.data.body, ...timelineTexts(timeline.data?.timeline ?? [])]}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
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
                  name={pull.data.authorName}
                  image={pull.data.authorImage}
                  avatar="sm"
                />
                commented
                <EditHistory
                  username={username}
                  repo={repo}
                  targetType="issue"
                  targetId={pull.data.issueId}
                  lastEdit={pull.data.lastEdit}
                />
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
          {pinned?.data && (
            <PinButton
              username={username}
              repo={repo}
              number={Number(number)}
              noun="pull request"
              pinned={pinned.data.pinned.some(
                (thread) => thread.number === Number(number),
              )}
            />
          )}
        </aside>
      </div>
    </ReferencedThreads>
  );
}
