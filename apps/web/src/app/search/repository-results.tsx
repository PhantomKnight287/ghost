import { BookMarked } from "lucide-react";
import { CursorPagination } from "@/components/cursor-pagination";
import { UrlFilters } from "@/components/filters/url-filters";
import { RepositoryCard } from "@/components/repository-card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { createServerClient } from "@/lib/api/server";
import {
  languageMenu,
  REPOSITORY_SORT,
  type repositoryFilters,
  VISIBILITY_FILTER,
} from "@/lib/url-filters";

const PAGE_SIZE = 20;

export async function RepositoryResults({
  query,
  cursor,
  filters,
  signedIn,
}: {
  query: string;
  cursor?: string;
  filters: ReturnType<typeof repositoryFilters>;
  signedIn: boolean;
}) {
  const client = await createServerClient();
  const { data } = await client.GET("/api/search/repositories", {
    params: {
      query: { ...filters, q: query || undefined, cursor, limit: PAGE_SIZE },
    },
  });
  if (!data) throw new Error(`Failed to search repositories for "${query}"`);

  return (
    <div className="flex flex-col gap-4">
      <UrlFilters
        filters={[
          languageMenu(data.languages),
          // Signed out, every repository shown is public.
          ...(signedIn ? [VISIBILITY_FILTER] : []),
        ]}
        sort={REPOSITORY_SORT}
      />

      {data.repositories.length > 0 ? (
        <div className="flex flex-col border-t">
          {data.repositories.map((repository) => (
            <RepositoryCard
              key={repository.id}
              showOwner
              repository={repository}
            />
          ))}
        </div>
      ) : (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BookMarked />
            </EmptyMedia>
            <EmptyTitle>No repositories found</EmptyTitle>
            <EmptyDescription>
              {filters.language || filters.visibility
                ? "No repository matches these filters."
                : query
                  ? `No repository you can see has “${query}” in its name or description.`
                  : "There are no public repositories yet."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      <CursorPagination
        pathname="/search"
        params={{ q: query, type: "repositories", ...filters }}
        cursor={cursor}
        nextCursor={data.nextCursor}
      />
    </div>
  );
}
