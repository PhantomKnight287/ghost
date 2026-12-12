import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ReviewBar, whitespaceHref } from "./review-bar";

const render = (props: Partial<React.ComponentProps<typeof ReviewBar>> = {}) =>
  renderToStaticMarkup(
    <ReviewBar
      viewedCount={3}
      total={13}
      diffStyle="split"
      onDiffStyle={() => {}}
      ignoreWhitespace={false}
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

  test("links the whitespace toggle to this page with w=1", () => {
    expect(render()).toMatch(
      /<a[^>]*href="[^"]*\?w=1"[^>]*>[^]*Hide whitespace/,
    );
  });

  test("marks the whitespace toggle and diff style that are on", () => {
    const html = render({ ignoreWhitespace: true, diffStyle: "unified" });
    expect(html).toMatch(/aria-current="true"[^>]*>[^]*Hide whitespace/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Unified/);
  });
});

describe("whitespaceHref", () => {
  const files = "/u/r/pull/1/files";

  test("turns hiding on, keeping the other parameters", () => {
    expect(whitespaceHref(files, new URLSearchParams("a=1&a=2"), false)).toBe(
      `${files}?a=1&a=2&w=1`,
    );
  });

  test("replaces a stale w rather than repeating it", () => {
    expect(whitespaceHref(files, new URLSearchParams("w=0"), false)).toBe(
      `${files}?w=1`,
    );
  });

  test("turns hiding off, keeping the other parameters", () => {
    expect(whitespaceHref(files, new URLSearchParams("a=1&w=1"), true)).toBe(
      `${files}?a=1`,
    );
  });

  test("is just the path once nothing is left", () => {
    expect(whitespaceHref(files, new URLSearchParams("w=1"), true)).toBe(files);
  });

  test("falls back to a bare query without a path", () => {
    expect(whitespaceHref("", new URLSearchParams("w=1"), true)).toBe("?");
  });
});
