import { Suspense } from "react";

import { SectionBoundary } from "@/components/section-boundary";
import { LatestRelease, LatestReleaseSkeleton } from "../latest-release";
import {
  RepositoryContributors,
  RepositoryContributorsSkeleton,
} from "../repository-contributors";
import { RepositoryLanguagesSkeleton } from "../repository-languages";
import { RepositoryLanguagesSection } from "../repository-languages-section";

/** What the repository's first page shows beside its files. A slot, so that no other page asks for it, and coming back to this one does not ask again. */
export default async function RepositorySidebar({
  params,
}: PageProps<"/[username]/[repo]">) {
  const { username, repo } = await params;

  return (
    <>
      <SectionBoundary name="the latest release">
        <Suspense fallback={<LatestReleaseSkeleton />}>
          <LatestRelease username={username} repo={repo} />
        </Suspense>
      </SectionBoundary>

      <SectionBoundary name="the contributors">
        <Suspense fallback={<RepositoryContributorsSkeleton />}>
          <RepositoryContributors username={username} repo={repo} />
        </Suspense>
      </SectionBoundary>

      {/* Its own fetch: a first-ever language count of a big repository must not hold up the file listing. */}
      <SectionBoundary name="the languages">
        <Suspense fallback={<RepositoryLanguagesSkeleton />}>
          <RepositoryLanguagesSection username={username} repo={repo} />
        </Suspense>
      </SectionBoundary>
    </>
  );
}
