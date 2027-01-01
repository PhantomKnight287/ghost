import { Link } from "@/components/link";
import type { components } from "@/lib/api/v1";
import {
  hasFilter,
  languageFilter,
  pathFilter,
  repositoryFilter,
  toggleFilter,
} from "@/lib/code-query";
import { cn } from "@/lib/utils";

const SHOWN = 5;

type Facet = components["schemas"]["CodeSearchFacetDTO"];

/** What the results can be narrowed to, each written into the query as its filter: beside them, or folded above them on a phone. */
export function CodeSearchFacets({
  query,
  facets,
  pathname,
  params = {},
}: {
  query: string;
  facets: components["schemas"]["CodeSearchFacetsDTO"] &
    Partial<components["schemas"]["PublicCodeSearchFacetsDTO"]>;
  pathname: string;
  /** The page's other query parameters, kept on every link. */
  params?: Record<string, string>;
}) {
  const groups = [
    {
      title: "Repositories",
      facets: facets.repositories ?? [],
      filterOf: repositoryFilter,
    },
    { title: "Languages", facets: facets.languages, filterOf: languageFilter },
    { title: "Paths", facets: facets.paths, filterOf: pathFilter },
  ].filter((group) => group.facets.length > 0);
  if (groups.length === 0) return null;

  const link = (facet: Facet, filter: string) => {
    const isOn = hasFilter(query, filter);
    return (
      <li key={facet.name}>
        <Link
          href={`${pathname}?${new URLSearchParams({ ...params, q: toggleFilter(query, filter) })}`}
          aria-current={isOn || undefined}
          title={facet.name}
          className={cn(
            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground",
            isOn && "bg-accent font-medium text-foreground",
          )}
        >
          <span className="min-w-0 flex-1 truncate">{facet.name}</span>
          <span className="text-xs tabular-nums">{facet.count}</span>
        </Link>
      </li>
    );
  };
  const lists = groups.map(({ title, facets, filterOf }) => (
    <section key={title} aria-label={title}>
      <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
        {title}
      </h2>
      <ul>
        {facets
          .slice(0, SHOWN)
          .map((facet) => link(facet, filterOf(facet.name)))}
      </ul>
      {facets.length > SHOWN && (
        <details>
          <summary className="cursor-pointer rounded-md px-2 py-1.5 text-sm text-primary hover:underline">
            {facets.length - SHOWN} more
          </summary>
          <ul>
            {facets
              .slice(SHOWN)
              .map((facet) => link(facet, filterOf(facet.name)))}
          </ul>
        </details>
      )}
    </section>
  ));

  return (
    <>
      <aside
        aria-label="Narrow the results"
        className="hidden w-52 shrink-0 flex-col gap-5 md:flex"
      >
        {lists}
      </aside>
      <details className="rounded-lg border md:hidden">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
          Filter
        </summary>
        <div className="flex flex-col gap-4 border-t p-2">{lists}</div>
      </details>
    </>
  );
}
