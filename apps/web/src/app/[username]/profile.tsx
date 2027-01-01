import { Globe, Mail, MapPin } from "lucide-react";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { SectionBoundary } from "@/components/section-boundary";
import { Link } from "@/components/link";
import { CursorPagination } from "@/components/cursor-pagination";
import { ProfileAvatar } from "@/components/users/profile-avatar";
import { MembershipActions } from "./membership-actions";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  RepositoryReadme,
  RepositoryReadmeSkeleton,
} from "@/components/repositories/repository-readme";
import { ContributionGraphSkeleton } from "./contribution-graph";
import {
  OrganizationTeamList,
  OrganizationTeamListSkeleton,
} from "./organization-team-list";
import { PeopleList, PeopleListSkeleton, PersonCard } from "./people-list";
import { PinnedRepositories } from "./pinned-repositories";
import { ProfileContributions } from "./profile-contributions";
import { UserOrganizations } from "./user-organizations";
import { createServerClient, getAdminOrganizations } from "@/lib/api/server";
import { plural } from "@/lib/og";
import { cn } from "@/lib/utils";

import { ProfileTabs, type RepositoryListFilters } from "./page.client";

export async function Profile({
  username,
  viewer,
  query,
  filters,
  cursor,
}: {
  username: string;
  viewer: string;
  query: string;
  filters: RepositoryListFilters;
  cursor?: string;
}) {
  const client = await createServerClient();
  const [profile, organization, { data, error, response }] = await Promise.all([
    client.GET("/api/users/{username}", { params: { path: { username } } }),
    client.GET("/api/organizations/{slug}", {
      params: { path: { slug: username } },
    }),
    client.GET("/api/repositories/{username}", {
      params: {
        path: { username },
        query: {
          ...filters,
          limit: 20,
          q: query || undefined,
          cursor,
        },
      },
    }),
  ]);

  if (response.status === 404) {
    notFound();
  }

  if (error || !data) {
    throw new Error(`Failed to load repositories for ${username}`);
  }

  const org = organization.data;
  // May create repositories here: the user themselves, or an admin of the organization.
  const isViewer = org
    ? (await getAdminOrganizations()).includes(username)
    : viewer === username;

  return (
    <main className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-[minmax(0,1fr)] gap-8 px-4 py-8 md:grid-cols-[280px_minmax(0,1fr)] md:px-6">
      <aside className="flex flex-col gap-4">
        <ProfileAvatar
          name={username}
          image={org ? org.logo : profile.data?.image}
          className={cn(
            org ? "size-24 rounded-2xl" : "size-40 rounded-full md:size-64",
          )}
          fallbackClassName="text-4xl"
        />

        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {org?.name ?? profile.data?.name ?? username}
          </h1>
          <p className="flex items-center gap-2 text-lg text-muted-foreground">
            {username}
            {org && <Badge variant="outline">Organization</Badge>}
          </p>
          {org?.description && (
            <p className="pt-1 text-sm text-balance">{org.description}</p>
          )}
        </div>

        {org && (org.location || org.website || org.email) && (
          <ul className="flex flex-col gap-1.5 text-sm text-muted-foreground">
            {org.location && (
              <li className="flex items-center gap-2">
                <MapPin className="size-4 shrink-0" />
                {org.location}
              </li>
            )}
            {org.website && (
              <li className="flex min-w-0 items-center gap-2">
                <Globe className="size-4 shrink-0" />
                <a
                  href={org.website}
                  rel="nofollow noopener noreferrer"
                  target="_blank"
                  className="truncate hover:underline"
                >
                  {org.website.replace(/^https?:\/\//, "")}
                </a>
              </li>
            )}
            {org.email && (
              <li className="flex min-w-0 items-center gap-2">
                <Mail className="size-4 shrink-0" />
                <a
                  href={`mailto:${org.email}`}
                  className="truncate hover:underline"
                >
                  {org.email}
                </a>
              </li>
            )}
          </ul>
        )}

        {org && isViewer && (
          <Link
            href={`/${username}/settings`}
            className={buttonVariants({
              className: "w-full",
              variant: "outline",
            })}
          >
            Settings
          </Link>
        )}
        {!org && isViewer && (
          <Link
            href="/settings"
            className={buttonVariants({
              className: "w-full",
              variant: "outline",
            })}
          >
            Edit profile
          </Link>
        )}
        <Separator />

        <p className="text-sm text-muted-foreground">
          {org
            ? [
                // Membership is private: only members are told how many there are.
                org.viewerRole && plural(org.members.length, "member"),
                plural(
                  org.repositoryCount,
                  "public repository",
                  "public repositories",
                ),
              ]
                .filter(Boolean)
                .join(" · ")
            : profile.data
              ? `${plural(profile.data.repositoryCount, "repository", "repositories")} · ${plural(profile.data.starCount, "star")}`
              : "No bio yet."}
        </p>
        {org?.viewerRole && viewer && (
          <MembershipActions
            slug={username}
            isPublic={
              org.members.find((member) => member.username === viewer)
                ?.public ?? false
            }
          />
        )}
      </aside>

      <section className="flex flex-col gap-6">
        <ProfileTabs
          username={username}
          isViewer={isViewer}
          owners={viewer ? [viewer] : []}
          extraTabs={
            org
              ? [
                  {
                    value: "people",
                    label: "People",
                    content: (
                      <PeopleList
                        empty={
                          org.viewerRole
                            ? `${username} has no members yet.`
                            : `Nobody in ${username} has made their membership public.`
                        }
                      >
                        {org.members.map((member) => (
                          <PersonCard
                            key={member.username}
                            handle={member.username}
                            name={member.name}
                            image={member.image}
                          />
                        ))}
                      </PeopleList>
                    ),
                  },
                  // Teams are for members only.
                  ...(org.viewerRole
                    ? [
                        {
                          value: "teams",
                          label: "Teams",
                          content: (
                            <SectionBoundary name="the teams">
                              <Suspense
                                fallback={<OrganizationTeamListSkeleton />}
                              >
                                <OrganizationTeamList slug={username} />
                              </Suspense>
                            </SectionBoundary>
                          ),
                        },
                      ]
                    : []),
                ]
              : [
                  {
                    value: "organizations",
                    label: "Organizations",
                    content: (
                      <SectionBoundary name="the organizations">
                        <Suspense fallback={<PeopleListSkeleton />}>
                          <UserOrganizations
                            username={username}
                            isViewer={isViewer}
                          />
                        </Suspense>
                      </SectionBoundary>
                    ),
                  },
                ]
          }
          repositories={data.repositories}
          languages={data.languages}
          // Those who can see its private repositories, if it has any.
          seesPrivate={org ? Boolean(org.viewerRole) : isViewer}
          query={query}
          filters={filters}
          pagination={
            <CursorPagination
              pathname={`/${username}`}
              params={{ tab: "repositories", q: query, ...filters }}
              cursor={cursor}
              nextCursor={data.nextCursor}
            />
          }
          overview={
            <>
              <SectionBoundary name="the README">
                <Suspense fallback={<RepositoryReadmeSkeleton bare />}>
                  {/* The README of user/user is that person's bio; an organization's lives at .ghost/profile/README.md. */}
                  <RepositoryReadme
                    owner={username}
                    slug={org ? ".ghost" : username}
                    path={org ? "profile" : undefined}
                    bare
                    fallback={
                      <p className="text-sm text-muted-foreground">
                        {isViewer
                          ? `Introduce ${org ? "the organization" : "yourself"}: add ${org ? "profile/README.md to a public repository named .ghost" : `a README to a public repository named ${username}`} and it shows here.`
                          : `${username} hasn't written a profile README yet.`}
                      </p>
                    }
                  />
                </Suspense>
              </SectionBoundary>
              {org && org.pinned.length > 0 && (
                <PinnedRepositories owner={username} pinned={org.pinned} />
              )}
              {!org && (
                <SectionBoundary name="the contributions">
                  <Suspense fallback={<ContributionGraphSkeleton />}>
                    <ProfileContributions username={username} />
                  </Suspense>
                </SectionBoundary>
              )}
            </>
          }
        />
      </section>
    </main>
  );
}

export function ProfileSkeleton() {
  return (
    <main className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-[minmax(0,1fr)] gap-8 px-4 py-8 md:grid-cols-[280px_minmax(0,1fr)] md:px-6">
      <aside className="flex flex-col gap-4">
        <Skeleton className="size-40 rounded-full md:size-64" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-40" />
          <Skeleton className="h-5 w-28" />
        </div>
        <Skeleton className="h-9 w-full" />
      </aside>
      <section className="flex flex-col gap-6">
        <Skeleton className="h-9 w-64" />
        <RepositoryReadmeSkeleton bare />
      </section>
    </main>
  );
}
