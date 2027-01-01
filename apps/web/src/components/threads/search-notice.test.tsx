import { describe, expect, test } from "bun:test";
import { parseIssueSearch } from "@ghost/issue-search";
import { renderToStaticMarkup } from "react-dom/server";

import { SearchNotice } from "./search-notice";

const render = (query: string) =>
  renderToStaticMarkup(
    <SearchNotice
      query={query}
      search={parseIssueSearch(query)}
      kind="issues"
      username="ada"
      repo="tools"
    />,
  );

describe("SearchNotice", () => {
  test("names what was ignored", () => {
    const html = render("is:issue milestone:v1 label:bug");
    expect(html).toContain("milestone:v1");
    expect(html).not.toContain("label:bug");
  });

  test("says when the text was cut", () => {
    expect(render("a".repeat(201))).toContain("first 200 characters");
  });

  test("stays away when everything applies", () => {
    expect(render("is:issue state:open crash")).toBe("");
  });
});
