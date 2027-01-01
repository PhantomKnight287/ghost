import { Search } from "lucide-react";
import { CodeSearchFacets } from "@/components/search/code-search-facets";
import { CodeSearchHint } from "@/components/search/code-search-hint";
import { CodeSearchResults } from "@/components/search/code-search-results";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { searchCode } from "@/lib/api/code-search";

export async function CodeResults({ query }: { query: string }) {
  if (!query) {
    return (
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Search />
          </EmptyMedia>
          <EmptyTitle>Search code</EmptyTitle>
          <EmptyDescription>
            Type in the search bar above to search the code of public
            repositories. <CodeSearchHint />
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const { data, error } = await searchCode({ query });

  return (
    <div className="flex flex-col gap-4 md:flex-row md:gap-8">
      {data && (
        <CodeSearchFacets
          query={query}
          // A directory means nothing across repositories.
          facets={{ ...data.facets, paths: [] }}
          pathname="/search"
          params={{ type: "code" }}
        />
      )}
      <div className="min-w-0 flex-1">
        <CodeSearchResults
          query={query}
          files={data?.files ?? []}
          nextCursor={data?.nextCursor ?? null}
          error={error?.message}
        />
      </div>
    </div>
  );
}
