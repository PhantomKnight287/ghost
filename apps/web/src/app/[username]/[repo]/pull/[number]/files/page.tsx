import { ReferencedThreads } from "@/components/referenced-threads";
import { timelineTexts } from "@/components/issues/common";
import { OwnersBadge } from "@/components/codeowners/owners-badge";
import { ReviewDiff } from "@/components/pull-requests/review-diff";
import {
  createServerClient,
  getCodeOwners,
  getServerSession,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import { API_URL } from "@/lib/env";
import type { PullRequestReview } from "@/types/pull-request";
import { atLeast } from "@ghost/permissions";

export default async function PullRequestFilesPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/pull/[number]/files">) {
  const { username, repo, number } = await params;
  const query = await searchParams;
  const ignoreWhitespace = query.w === "1";

  const [session, client, role] = await Promise.all([
    getServerSession(),
    createServerClient(),
    getViewerRole(username, repo),
  ]);
  const path = { username, repo, number: Number(number) };
  const [summary, pull, timeline, pending, threads] = await Promise.all([
    client.GET("/api/repositories/{username}/{repo}/pulls/{number}/files", {
      params: { path },
    }),
    client.GET("/api/repositories/{username}/{repo}/pulls/{number}", {
      params: { path },
    }),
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
      { params: { path } },
    ),
  ]);

  notFoundIfHidden(summary.response);
  if (!summary.data || !pull.data) {
    throw new Error(`Failed to read the diff of pull request #${number}`);
  }

  const viewer = session?.user.username ?? null;
  const owners = await getCodeOwners(
    username,
    repo,
    pull.data.base.ref,
    summary.data.files.map((file) => file.path),
  );
  // Owners name teams, so the viewer's own are found by reading each team; one they cannot read is one they are not in.
  const teams = viewer
    ? [...new Set(Object.values(owners).flat())].filter((owner) =>
        owner.includes("/"),
      )
    : [];
  const memberships = await Promise.all(
    teams.map(async (team) => {
      const [slug, name] = team.slice(1).split("/");
      const { data } = await client.GET(
        "/api/organizations/{slug}/teams/{team}",
        { params: { path: { slug, team: name } } },
      );
      return data?.members.some((member) => member.username === viewer)
        ? team
        : null;
    }),
  );
  const mine = new Set(viewer ? [`@${viewer}`, ...memberships] : []);
  // ponytail: the first 100 annotations of each run on the head; the run's own row pages the rest.
  const annotated = (pull.data.checks?.checkRuns ?? []).filter(
    (run) => run.headSha === summary.data.to && run.output.annotationsCount > 0,
  );
  const checkAnnotations = (
    await Promise.all(
      annotated.map(async (run) => {
        const { data } = await client.GET(
          "/api/repositories/{username}/{repo}/check-runs/{id}/annotations",
          { params: { path: { ...run.repository, id: run.id } } },
        );
        return (data?.annotations ?? []).map((annotation) => ({
          annotation,
          run: { name: run.name, appSlug: run.app.slug },
        }));
      }),
    )
  ).flat();

  return (
    <ReferencedThreads
      repository={{ username, repo }}
      texts={timelineTexts([
        ...(timeline.data?.timeline ?? []),
        ...(pending?.data?.review ? [pending.data.review] : []),
      ])}
    >
      <ReviewDiff
        // a new head or base remounts, so the viewed marks, patches and blobs all come from one render
        key={`${summary.data.from}..${summary.data.to}`}
        username={username}
        repo={repo}
        number={Number(number)}
        viewer={viewer}
        canModerate={atLeast(role, "write")}
        from={summary.data.from}
        to={summary.data.to}
        files={summary.data.files}
        ignoreWhitespace={ignoreWhitespace}
        headers={Object.fromEntries(
          Object.entries(owners).map(([file, logins]) => [
            file,
            <OwnersBadge
              key={file}
              logins={logins}
              mine={logins.some((login) => mine.has(login))}
            />,
          ]),
        )}
        // pinned to the listed range, so a lazy patch never shows a later head than the viewed marks were made against
        patchUrl={`${API_URL}/api/repositories/${username}/${repo}/pulls/${number}/patch?${new URLSearchParams({ from: summary.data.from, to: summary.data.to })}`}
        reviews={(timeline.data?.timeline ?? []).filter(
          (item): item is PullRequestReview => item.kind === "review",
        )}
        pending={pending?.data?.review ?? null}
        // lines placed at another head would put threads on the wrong ones, so a mismatch places none
        lines={
          threads.data?.from === summary.data.from &&
          threads.data.to === summary.data.to
            ? threads.data.lines
            : null
        }
        checkAnnotations={checkAnnotations}
        open={pull.data.state === "open"}
        isAuthor={viewer === pull.data.authorUsername}
        baseBlobUrl={`${API_URL}/api/repositories/${username}/${repo}/blob`}
        blobUrl={
          pull.data.head.username &&
          `${API_URL}/api/repositories/${pull.data.head.username}/${pull.data.head.slug}/blob`
        }
      />
    </ReferencedThreads>
  );
}
