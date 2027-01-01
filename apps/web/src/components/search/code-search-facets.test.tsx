import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CodeSearchFacets } from "./code-search-facets";

const named = (...names: string[]) => names.map((name) => ({ name, count: 2 }));
const render = (
  query: string,
  facets: { languages?: string[]; paths?: string[] },
) =>
  renderToStaticMarkup(
    <CodeSearchFacets
      query={query}
      facets={{
        languages: named(...(facets.languages ?? [])),
        paths: named(...(facets.paths ?? [])),
      }}
      pathname="/ada/tools/search"
      params={{ type: "code" }}
    />,
  );

describe("CodeSearchFacets", () => {
  test("links each language and directory to the narrowed search", () => {
    const html = render("cursor", { languages: ["CSS"], paths: ["apps/web"] });
    expect(html).toContain(
      'href="/ada/tools/search?type=code&amp;q=cursor+lang%3ACSS"',
    );
    expect(html).toContain("q=cursor+file%3A%5Eapps%2Fweb%2F");
  });

  test("marks the one that is on, and links it back off", () => {
    const html = render("cursor lang:css", { languages: ["CSS"] });
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('href="/ada/tools/search?type=code&amp;q=cursor"');
  });

  test("folds away all but the first five", () => {
    expect(render("x", { paths: ["a", "b", "c", "d", "e"] })).not.toContain(
      "more</summary>",
    );
    expect(
      render("x", { paths: ["a", "b", "c", "d", "e", "f", "g"] }),
    ).toContain("more</summary>");
  });

  test("shows nothing when there is nothing to narrow to", () => {
    expect(render("x", {})).toBe("");
  });
});
