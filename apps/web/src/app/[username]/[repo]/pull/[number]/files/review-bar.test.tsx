import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ReviewBar } from "./review-bar";

const render = (props: Partial<React.ComponentProps<typeof ReviewBar>> = {}) =>
  renderToStaticMarkup(
    <ReviewBar
      viewedCount={3}
      total={13}
      diffStyle="split"
      onDiffStyle={() => {}}
      ignoreWhitespace={false}
      whitespaceHref="?w=1"
      review={<form />}
      pendingCount={0}
      {...props}
    />,
  );

describe("ReviewBar", () => {
  test("shows how many files are viewed", () => {
    expect(render()).toContain("3 / 13 viewed");
  });

  test("hides the count with no files or when signed out", () => {
    expect(render({ total: 0 })).not.toContain("viewed");
    expect(render({ viewedCount: null })).not.toContain("viewed");
  });

  test("counts pending comments on the review button", () => {
    expect(render()).toContain("Review changes");
    expect(render({ pendingCount: 2 })).toContain("Review changes (2)");
  });

  test("has no review button when the viewer cannot review", () => {
    expect(render({ review: null })).not.toContain("Review changes");
  });

  test("links the whitespace toggle to whitespaceHref", () => {
    expect(render()).toMatch(/<a[^>]*href="\?w=1"[^>]*>[^]*Hide whitespace/);
  });

  test("marks the whitespace toggle and diff style that are on", () => {
    const html = render({ ignoreWhitespace: true, diffStyle: "unified" });
    expect(html).toMatch(/aria-current="true"[^>]*>[^]*Hide whitespace/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Unified/);
  });
});
