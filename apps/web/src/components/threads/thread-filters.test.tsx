import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ push() {}, replace() {} }),
}));

const { ThreadFilters } = await import("./thread-filters");
const { ThreadQueryProvider } = await import("./thread-query");

const render = ({
  kind = "pulls",
  query = "is:pr state:open",
  counts = { open: 3, closed: 2, merged: 1 },
}: {
  kind?: "issues" | "pulls";
  query?: string;
  counts?: Parameters<typeof ThreadFilters>[0]["counts"];
} = {}) =>
  renderToStaticMarkup(
    <ThreadQueryProvider username="ada" repo="tools" kind={kind} query={query}>
      <ThreadFilters viewer="ada" labels={[]} counts={counts} />
    </ThreadQueryProvider>,
  );

describe("ThreadFilters", () => {
  test("marks the state shown, and keeps the other filters on the way to another", () => {
    const html = render({ query: "is:pr state:open label:bug" });
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>Open</);
    expect(html).toContain(
      'href="/ada/tools/pulls?q=is%3Apr+is%3Amerged+label%3Abug"',
    );
  });

  test("links to a state the query names but does not show", () => {
    expect(render({ query: "is:pr is:merged state:closed" })).toContain(
      'href="/ada/tools/pulls?q=is%3Apr+state%3Aclosed"',
    );
  });

  test("marks no state when the query names none", () => {
    expect(render({ query: "is:pr" })).not.toContain('aria-current="page"');
  });

  test("leaves merged and reviews to pull requests", () => {
    const html = render({
      kind: "issues",
      query: "is:issue state:open",
      counts: { open: 3, closed: 2 },
    });
    expect(html).not.toContain("Merged");
    expect(html).not.toContain("Reviews");
  });

  test("marks the menus whose filter is on, and names the sort", () => {
    const html = render({
      query: "is:pr no:assignee review:approved sort:comments",
    });
    expect(html.match(/data-on="true"/g)).toHaveLength(2);
    expect(html).toContain("Most commented");
  });
});
