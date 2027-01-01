import type { parseIssueSearch } from "@ghost/issue-search";
import { Fragment } from "react";

import { DOCS_URL } from "@/lib/env";
import { ignoredFilters, MAX_TEXT, type ThreadKind } from "@/lib/thread-search";

/** Says which parts of a query the list below does not apply, so a list that looks filtered is. Renders nothing when all of it applies. */
export function SearchNotice({
  query,
  search,
  kind,
  username,
  repo,
}: {
  query: string;
  search: ReturnType<typeof parseIssueSearch>;
  kind: ThreadKind;
  username: string;
  repo: string;
}) {
  const ignored = ignoredFilters(query, search, kind, { username, repo });
  const isCut = search.text.length > MAX_TEXT;
  if (ignored.length === 0 && !isCut) return null;

  return (
    <p role="status" className="text-sm wrap-anywhere text-muted-foreground">
      {ignored.length > 0 && (
        <>
          Ignored{" "}
          {ignored.map((text, i) => (
            <Fragment key={i}>
              {i > 0 && ", "}
              <code className="rounded bg-muted px-1 py-0.5 text-foreground">
                {text}
              </code>
            </Fragment>
          ))}
          , which this list cannot filter by.{" "}
        </>
      )}
      {isCut && <>Only the first {MAX_TEXT} characters were searched for. </>}
      <a
        href={`${DOCS_URL}/search/issues-and-pull-requests`}
        className="text-primary hover:underline"
      >
        Filters you can use
      </a>
    </p>
  );
}
