import { ReferencedThreads } from "@/components/referenced-threads";
import { timelineTexts } from "@/components/issues/common";
import { ReviewDiff } from "@/components/pull-requests/review-diff";
import { CommitChecks } from "@/components/repositories/commit-checks";
import { CommitHeader } from "@/components/repositories/commit-header";
import {
  createServerClient,
  getServerSession,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import { API_URL } from "@/lib/env";
import type { PullRequestReview } from "@/types/pull-request";
import { atLeast } from "@ghost/permissions";

import { CommitStepper } from "./commit-stepper";

export default async function PullRequestCommitPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/pull/[number]/commits/[sha]">) {
  const { username, repo, number, sha } = await params;
  const { w } = await searchParams;

  const [session, client, role] = await Promise.all([
    getServerSession(),
    createServerClient(),
    getViewerRole(username, repo),
  ]);
  const path = { username, repo, number: Number(number) };
  const [pull, position, timeline, pending, threads] = await Promise.all([
    client.GET("/api/repositories/{username}/{repo}/pulls/{number}", {
      params: { path },
    }),
    client.GET(
      "/api/repositories/{username}/{repo}/pulls/{number}/commits/{sha}",
      { params: { path: { ...path, sha } } },
    ),
    client.GET("/api/repositories/{username}/{repo}/issues/{number}/timeline", {
      params: { path },
    }),
    session
      ? client.GET(
          "/api/repositories/{username}/{repo}/pulls/{number}/reviews/pending",
          { params: { path } },
        )
      : null,
    client.GET(
      "/api/repositories/{username}/{repo}/pulls/{number}/outdated-threads",
      { params: { path, query: { commit: sha } } },
    ),
  ]);

  notFoundIfHidden(pull.response);
  notFoundIfHidden(position.response);
  if (!pull.data || !position.data) {
    throw new Error(`Failed to read pull request #${number}`);
  }

  // These commits are reachable in the head repository, which is a different repository - and a different object store - whenever the request is a fork. A merge copied them into the base, which is all that is left once the head repository is deleted.
  const { head } = pull.data;
  const owner = head.username ?? username;
  const slug = head.username ? (head.slug ?? repo) : repo;
  const commitPath = { username: owner, slug, sha };
  const commit = await client.GET(
    "/api/repositories/{username}/{slug}/commits/{sha}",
    { params: { path: commitPath } },
  );
  notFoundIfHidden(commit.response);
  if (!commit.data) throw new Error(`Failed to read commit ${sha}`);

  const viewer = session?.user.username ?? null;
  const source = `${API_URL}/api/repositories/${owner}/${slug}`;

  return (
    <ReferencedThreads
      repository={{ username, repo }}
      texts={timelineTexts([
        ...(timeline.data?.timeline ?? []),
        ...(pending?.data?.review ? [pending.data.review] : []),
      ])}
    >
      <div className="flex flex-col gap-4">
        <CommitHeader
          commit={commit.data}
          browseHref={`/${owner}/${slug}/tree/${sha}`}
        >
          <CommitStepper
            base={`/${username}/${repo}/pull/${number}/commits`}
            {...position.data}
          />
        </CommitHeader>

        <CommitChecks
          checks={commit.data.checks}
          repository={{ username, repo }}
          canRerun={atLeast(role, "write")}
        />

        <ReviewDiff
          // another commit remounts, so an open comment form never carries over to it
          key={sha}
          username={username}
          repo={repo}
          number={Number(number)}
          viewer={viewer}
          canModerate={atLeast(role, "write")}
          commit={sha}
          from={threads.data?.from ?? null}
          to={sha}
          files={commit.data.files}
          ignoreWhitespace={w === "1"}
          patchUrl={`${source}/commits/${sha}/patch`}
          reviews={(timeline.data?.timeline ?? []).filter(
            (item): item is PullRequestReview => item.kind === "review",
          )}
          pending={pending?.data?.review ?? null}
          // a commit with no parent has no range to place threads on
          lines={threads.data?.lines ?? []}
          open={pull.data.state === "open"}
          isAuthor={viewer === pull.data.authorUsername}
          baseBlobUrl={`${source}/blob`}
          blobUrl={`${source}/blob`}
        />
      </div>
    </ReferencedThreads>
  );
}
