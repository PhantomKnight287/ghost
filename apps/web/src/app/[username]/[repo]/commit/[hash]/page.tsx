import { DiffWorkspace } from "@/components/diffs/diff-workspace";
import { CommitChecks } from "@/components/repositories/commit-checks";
import { CommitHeader } from "@/components/repositories/commit-header";
import { atLeast } from "@ghost/permissions";
import {
  createServerClient,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import { API_URL } from "@/lib/env";

export default async function RepositoryCommitPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/commit/[hash]">) {
  const { username, repo, hash } = await params;
  const { w } = await searchParams;

  const [client, role] = await Promise.all([
    createServerClient(),
    getViewerRole(username, repo),
  ]);

  const commit = await client.GET(
    "/api/repositories/{username}/{slug}/commits/{sha}",
    { params: { path: { username, slug: repo, sha: hash } } },
  );

  notFoundIfHidden(commit.response);
  if (!commit.data) throw new Error(`Failed to read commit ${hash}`);

  return (
    <div className="flex flex-col gap-4">
      <CommitHeader
        commit={commit.data}
        browseHref={`/${username}/${repo}/tree/${commit.data.sha}`}
      />

      <CommitChecks
        checks={commit.data.checks}
        repository={{ username, repo }}
        canRerun={atLeast(role, "write")}
      />

      <DiffWorkspace
        patchUrl={`${API_URL}/api/repositories/${username}/${repo}/commits/${hash}/patch`}
        files={commit.data.files}
        ignoreWhitespace={w === "1"}
        empty="This commit has no textual changes."
      />
    </div>
  );
}
