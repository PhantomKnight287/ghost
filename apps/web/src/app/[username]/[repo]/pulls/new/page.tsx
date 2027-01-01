import { CreatePullRequestForm } from "./create-pull-request-form";
import { Link } from "@/components/link";
import { DiffView } from "@/components/pull-requests/diff-view";
import { CommandsField } from "@/components/repositories/clone-popover";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  createServerClient,
  requireViewer,
  notFoundIfHidden,
} from "@/lib/api/server";
import { API_URL } from "@/lib/env";
import { atLeast } from "@ghost/permissions";
import { initialPullRequestBody } from "@/lib/pull-request-templates";
import { searchParamsOf } from "@/lib/search-params";

export default async function NewPullRequestPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/pulls/new">) {
  const { username, repo } = await params;
  const selected = await searchParams;
  const query = searchParamsOf(selected);

  const [viewer, client] = await Promise.all([
    requireViewer(`/${username}/${repo}/pulls/new`, query),
    createServerClient(),
  ]);

  const repository = await client.GET("/api/repositories/{username}/{slug}", {
    params: { path: { username, slug: repo } },
  });

  notFoundIfHidden(repository.response);
  if (!repository.data) throw new Error(`Failed to load ${username}/${repo}`);

  const viewerForkSlug = repository.data.viewerForkSlug;
  const canPush = atLeast(repository.data.viewerRole, "write");

  // Branches of this repository, and of the viewer's fork when they have one - a fork's branch is proposed as `owner:branch`, which is what the API resolves.
  const [branches, forkBranches, template] = await Promise.all([
    client.GET("/api/repositories/{username}/{slug}/branches", {
      params: { path: { username, slug: repo } },
    }),
    viewerForkSlug
      ? client.GET("/api/repositories/{username}/{slug}/branches", {
          params: { path: { username: viewer, slug: viewerForkSlug } },
        })
      : null,
    client.GET("/api/repositories/{username}/{slug}/pull-request-templates", {
      params: { path: { username, slug: repo } },
    }),
  ]);

  const own = branches.data?.branches ?? [];
  const heads = [
    ...own,
    ...(forkBranches?.data?.branches ?? []).map(
      (branch) => `${viewer}:${branch}`,
    ),
  ];

  const base =
    typeof selected.base === "string" && own.includes(selected.base)
      ? selected.base
      : (branches.data?.defaultBranch ?? own[0] ?? "");
  const head =
    typeof selected.head === "string" && heads.includes(selected.head)
      ? selected.head
      : "";

  // An empty list would let a pull request go out without the template the repository asks for, so a failed read fails the page, whose error page offers a retry.
  if (!template.data)
    throw new Error(
      `Failed to load the pull request templates of ${username}/${repo}`,
    );

  // GitHub's compare links: ?template= picks a directory template, ?title= and ?body= prefill.
  const templates = template.data;
  const initial = initialPullRequestBody(templates, {
    template: typeof selected.template === "string" ? selected.template : null,
    body: typeof selected.body === "string" ? selected.body : null,
  });

  const comparison =
    base && head
      ? await client.GET("/api/repositories/{username}/{repo}/pulls/compare", {
          params: { path: { username, repo }, query: { base, head } },
        })
      : null;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">Open a pull request</h1>
        <p className="text-sm text-muted-foreground">
          Propose the commits on one branch for merging into another.
        </p>
      </div>

      {repository.data.parent && (
        <p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
          Proposing these changes to{" "}
          <Link
            href={`/${repository.data.parent.username}/${repository.data.parent.slug}/pulls/new`}
            className="text-primary hover:underline"
          >
            {repository.data.parent.username}/{repository.data.parent.name}
          </Link>{" "}
          instead? Open the request there, and this fork&apos;s branches will be
          offered as the source.
        </p>
      )}

      {!heads.some((branch) => branch !== base) ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>
              {own.length === 0
                ? "This repository is empty"
                : "There is no other branch to merge"}
            </EmptyTitle>
            <EmptyDescription>
              {own.length === 0
                ? "There is nothing to propose changes to until a first commit is pushed."
                : canPush
                  ? `Push your change on a branch of its own, and it can be proposed for ${base}:`
                  : "Fork the repository, push your change to the fork, and propose it from there."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {canPush && own.length > 0 && (
              <div className="w-full text-left">
                <CommandsField
                  commands={[
                    "git switch -c my-change",
                    "git add -A",
                    'git commit -m "Describe the change"',
                    "git push -u origin my-change",
                  ]}
                />
              </div>
            )}
            {canPush && own.length === 0 && (
              <Button asChild variant="outline" size="sm">
                <Link href={`/${username}/${repo}`}>See how to push</Link>
              </Button>
            )}
            {!canPush && own.length > 0 && (
              <Button asChild variant="outline" size="sm">
                <Link href={`/${username}/${repo}/fork`}>Fork</Link>
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : (
        <CreatePullRequestForm
          username={username}
          repo={repo}
          bases={own}
          heads={heads}
          defaultBase={base}
          defaultHead={head}
          defaultTitle={
            typeof selected.title === "string" ? selected.title : null
          }
          templates={templates}
          initial={initial}
        />
      )}

      {comparison?.data && (
        <DiffView
          from={comparison.data.from}
          to={comparison.data.to}
          files={comparison.data.files}
          patchUrl={`${API_URL}/api/repositories/${username}/${repo}/pulls/compare/patch?base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}`}
        />
      )}

      {comparison?.error && (
        <p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
          {comparison.error.message ?? "Could not compare these branches."}
        </p>
      )}
    </div>
  );
}
