import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { RepositoryAbout } from "./repository-about";
import { RepositoryFrame } from "./repository-frame";
import {
  createServerClient,
  getServerSession,
  notFoundIfHidden,
} from "@/lib/api/server";
import { canonicalPath, PATH_HEADER } from "@/lib/canonical-path";

import { FILE_TREE_COLLAPSED_COOKIE } from "./file-tree-cookie";
import { ImportBanner } from "./import-banner";

export async function generateMetadata({
  params,
}: LayoutProps<"/[username]/[repo]">): Promise<Metadata> {
  const { username, repo } = await params;
  const client = await createServerClient();
  const { data } = await client.GET("/api/repositories/{username}/{slug}", {
    params: { path: { username, slug: repo } },
  });

  const title = `${username}/${data?.slug ?? repo}`;
  const description = data?.description ?? `${title} on Ghost`;

  return {
    title,
    description,
    openGraph: { title, description, url: `/${username}/${repo}` },
  };
}

export default async function RepositoryLayout({
  params,
  children,
  sidebar,
}: LayoutProps<"/[username]/[repo]">) {
  const { username, repo } = await params;

  const [session, client, cookieStore] = await Promise.all([
    getServerSession(),
    createServerClient(),
    cookies(),
  ]);

  const repository = await client.GET("/api/repositories/{username}/{slug}", {
    params: { path: { username, slug: repo } },
  });

  notFoundIfHidden(repository.response);
  if (repository.error || !repository.data) {
    throw new Error(`Failed to load ${username}/${repo}`);
  }
  // An old name after a rename or transfer, or the name in another case, leads to the same page under the canonical name.
  if (repository.data.owner !== username || repository.data.slug !== repo) {
    redirect(
      canonicalPath((await headers()).get(PATH_HEADER), [
        repository.data.owner,
        repository.data.slug,
      ]),
    );
  }

  // The header needs the branches to read the revision out of the path; the rest of what it shows came with the repository.
  const branches = await client.GET(
    "/api/repositories/{username}/{slug}/branches",
    { params: { path: { username, slug: repo } } },
  );
  // Most repositories were never imported; a finished import leaves nothing to show either.
  const runningImport =
    repository.data.import && repository.data.import.status !== "succeeded"
      ? repository.data.import
      : null;
  const watch = session
    ? client
        .GET("/api/repositories/{username}/{repo}/subscription", {
          params: { path: { username, repo } },
        })
        .then(({ data }) => data ?? null)
    : Promise.resolve(null);

  return (
    <RepositoryFrame
      viewer={session?.user.username ?? ""}
      viewerRole={repository.data.viewerRole}
      username={username}
      slug={repository.data.slug}
      name={repository.data.name}
      description={repository.data.description}
      visibility={repository.data.visibility}
      defaultBranch={branches.data?.defaultBranch ?? null}
      branches={branches.data?.branches}
      starCount={repository.data.starCount}
      viewerHasStarred={repository.data.viewerHasStarred}
      watch={watch}
      forkCount={repository.data.forkCount}
      openPullRequestCount={repository.data.openPullRequestCount}
      openIssueCount={repository.data.openIssueCount}
      parent={repository.data.parent}
      fileTreeCollapsed={
        cookieStore.get(FILE_TREE_COLLAPSED_COOKIE)?.value === "1"
      }
      about={
        <RepositoryAbout
          username={username}
          slug={repository.data.slug}
          description={repository.data.description}
          starCount={repository.data.starCount}
          forkCount={repository.data.forkCount}
        />
      }
      sidebar={sidebar}
    >
      {runningImport && (
        <ImportBanner
          username={username}
          repo={repository.data.slug}
          viewerRole={repository.data.viewerRole}
          initial={runningImport}
        />
      )}
      {children}
    </RepositoryFrame>
  );
}
