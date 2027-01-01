import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

let query = "";
const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  usePathname: () => "/ada",
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({ push() {}, replace() {} }),
}));

const { UrlFilters } = await import("./url-filters");
const { languageMenu, REPOSITORY_SORT, TYPE_FILTER } = await import(
  "@/lib/url-filters"
);

const render = (at: string) => {
  query = at;
  return renderToStaticMarkup(
    <UrlFilters
      filters={[TYPE_FILTER, languageMenu(["Go", "Rust"])]}
      sort={REPOSITORY_SORT}
    />,
  );
};

describe("UrlFilters", () => {
  test("names each filter, and the order the list starts in", () => {
    const html = render("");
    expect(html).toContain("Type<");
    expect(html).toContain("Language<");
    expect(html).toContain("Last updated<");
    expect(html).not.toContain("Clear filters");
  });

  test("shows what is on, and offers to clear it", () => {
    const html = render("q=x&type=fork&language=go&sort=name&cursor=c");
    expect(html).toContain("Type: Forks<");
    expect(html).toContain("Language: Go<");
    expect(html).toContain("Name<");
    expect(html).toContain("Clear filters");
    expect(html).toMatch(/Filter<span[^>]*>2</);
  });

  test("passes over a fixed choice that is not one, as the page does", () => {
    const html = render("type=archived");
    expect(html).toContain("Type<");
    expect(html).not.toContain("Clear filters");
  });

  test("names a choice the list no longer offers, so it can be cleared", () => {
    expect(render("language=Zig")).toContain("Language: Zig<");
  });
});
