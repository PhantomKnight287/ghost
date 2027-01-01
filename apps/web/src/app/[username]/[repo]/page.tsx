import type { Metadata } from "next";
import { Suspense } from "react";
import { SectionBoundary } from "@/components/section-boundary";
import { RepositoryContents } from "@/components/repositories/repository-contents";
import { RepositoryEmptyState } from "./repository-empty-state";
import {
  RepositoryReadme,
  RepositoryReadmeSkeleton,
} from "@/components/repositories/repository-readme";
import { pageLinks } from "@/lib/agent-pages";
import { createServerClient, getViewerRole } from "@/lib/api/server";
import { atLeast } from "@ghost/permissions";
import { API_URL, sshCloneUrlFor } from "@/lib/env";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";

export async function generateMetadata({
  params,
}: PageProps<"/[username]/[repo]">): Promise<Metadata> {
  const { username, repo } = await params;
  return pageLinks(`/${username}/${repo}`);
}

export default async function RepositoryPage({
  params,
}: PageProps<"/[username]/[repo]">) {
  const { username, repo } = await params;

  const client = await createServerClient();
  const contents = await client.GET(
    "/api/repositories/{username}/{slug}/contents",
    { params: { path: { username, slug: repo } } },
  );

  if (!contents.data) {
    return (
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyTitle>Could not load repository files</EmptyTitle>
          <EmptyDescription>Try refreshing the page.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  // nothing pushed yet: no tip commit, so there is no tree to list either
  if (contents.data.commit === null) {
    if (!atLeast(await getViewerRole(username, repo), "write"))
      return (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>This repository is empty</EmptyTitle>
            <EmptyDescription>
              Nothing has been pushed to it yet.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      );

    return (
      <RepositoryEmptyState
        name={repo}
        cloneUrl={`${API_URL}/${username}/${repo}.git`}
        sshCloneUrl={sshCloneUrlFor(username, repo)}
        defaultBranch={
          contents.data.ref.replace(/^refs\/heads\//, "") || "main"
        }
      />
    );
  }

  return (
    <>
      <RepositoryContents
        contents={contents.data}
        owner={username}
        slug={repo}
      />
      <SectionBoundary name="the README">
        <Suspense fallback={<RepositoryReadmeSkeleton />}>
          <RepositoryReadme owner={username} slug={repo} />
        </Suspense>
      </SectionBoundary>
    </>
  );
}
