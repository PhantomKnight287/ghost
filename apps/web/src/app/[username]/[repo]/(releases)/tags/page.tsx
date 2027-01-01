import { atLeast } from "@ghost/permissions";
import { GitCommitHorizontal, Tag } from "lucide-react";
import type { Metadata } from "next";

import { Link } from "@/components/link";
import { CursorPagination } from "@/components/cursor-pagination";
import { FromNowHoverCard } from "@/components/from-now-card";
import { CommitVerificationBadge } from "@/components/repositories/commit-verification";
import { ProtectedRefBadge } from "@/components/rulesets/protected-ref-badge";
import {
  createServerClient,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";

import { DeleteTagButton } from "./delete-tag-button";

export async function generateMetadata({
  params,
}: PageProps<"/[username]/[repo]/tags">): Promise<Metadata> {
  const { username, repo } = await params;
  return { title: `Tags · ${username}/${repo}` };
}

export default async function TagsPage({
  params,
  searchParams,
}: PageProps<"/[username]/[repo]/tags">) {
  const { username, repo } = await params;
  const { cursor } = await searchParams;
  const pageCursor = typeof cursor === "string" ? cursor : undefined;

  const client = await createServerClient();
  const [role, tags, protectedRefs] = await Promise.all([
    getViewerRole(username, repo),
    client.GET("/api/repositories/{username}/{slug}/tags", {
      params: { path: { username, slug: repo }, query: { cursor: pageCursor } },
    }),
    client.GET("/api/repositories/{username}/{repo}/protected-refs", {
      params: { path: { username, repo }, query: { target: "tag" } },
    }),
  ]);

  notFoundIfHidden(tags.response);
  if (!tags.data) throw new Error(`Failed to list tags of ${username}/${repo}`);

  const canWrite = atLeast(role, "write");

  return (
    <div className="flex flex-col gap-4">
      {tags.data.tags.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>There aren&apos;t any tags here</EmptyTitle>
            <EmptyDescription>
              Push one with <code>git push origin v1.0.0</code>, or create one
              with a release.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="divide-y rounded-lg border">
          {tags.data.tags.map((tag) => {
            const protection =
              protectedRefs.data?.refs[`refs/tags/${tag.name}`];
            return (
              <li
                key={tag.name}
                className="flex items-center gap-3 px-4 py-3 text-sm"
              >
                <Tag className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/${username}/${repo}/tree/${encodeURIComponent(tag.name)}`}
                    className="truncate font-medium hover:underline"
                  >
                    {tag.name}
                  </Link>
                  <CommitVerificationBadge
                    verification={tag.verification}
                    className="ml-2"
                  />
                  {protection && (
                    <ProtectedRefBadge
                      protection={protection}
                      className="ml-2"
                    />
                  )}
                  <p className="truncate text-xs text-muted-foreground">
                    {tag.message && <>{tag.message} · </>}
                    <FromNowHoverCard date={tag.createdAt} />
                  </p>
                </div>
                <Link
                  href={`/${username}/${repo}/commit/${tag.sha}`}
                  className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                >
                  <GitCommitHorizontal className="size-3.5" />
                  <code>{tag.sha.slice(0, 7)}</code>
                </Link>
                {canWrite && (
                  <DeleteTagButton
                    username={username}
                    repo={repo}
                    tag={tag.name}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      <CursorPagination
        pathname={`/${username}/${repo}/tags`}
        cursor={pageCursor}
        nextCursor={tags.data.nextCursor}
      />
    </div>
  );
}
