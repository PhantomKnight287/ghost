import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ReviewPopover } from "@/components/pull-requests/review-popover";

import { DiffBar, whitespaceHref } from "./diff-bar";

const files = Array.from({ length: 13 }, (_, index) => ({
  path: `${index}.ts`,
  status: "M",
  additions: 2,
  deletions: 1,
}));

const render = (props: Partial<React.ComponentProps<typeof DiffBar>> = {}) =>
  renderToStaticMarkup(
    <DiffBar
      viewedCount={3}
      files={files}
      diffStyle="split"
      onDiffStyle={() => {}}
      ignoreWhitespace={false}
      {...props}
    />,
  );

describe("DiffBar", () => {
  test("shows how many files are viewed", () => {
    expect(render()).toContain("3 / 13 viewed");
  });

  test("hides the count with no files or when signed out", () => {
    expect(render({ files: [] })).not.toContain("viewed");
    expect(render({ viewedCount: null })).not.toContain("viewed");
  });

  test("counts what changed where files are not marked as viewed", () => {
    const html = render({ viewedCount: null });
    expect(html).toContain("13 changed files");
    expect(html).toContain("+26");
    expect(html).toContain("−13");
  });

  test("has no whitespace toggle where whitespace cannot be left out", () => {
    expect(render({ ignoreWhitespace: undefined })).not.toContain(
      "Hide whitespace",
    );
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

describe("ReviewPopover", () => {
  test("counts pending comments on its button", () => {
    const button = (pendingCount: number) =>
      renderToStaticMarkup(
        <ReviewPopover pendingCount={pendingCount}>
          <form />
        </ReviewPopover>,
      );
    expect(button(0)).toContain("Review changes");
    expect(button(2)).toContain("Review changes (2)");
  });
});
