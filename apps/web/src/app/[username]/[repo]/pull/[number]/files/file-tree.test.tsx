import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { PullRequestFile } from "@/types/pull-request";

import { FileTree } from "./file-tree";

const file = (
  path: string,
  viewerViewedState: PullRequestFile["viewerViewedState"],
) =>
  ({ path, additions: 3, deletions: 1, viewerViewedState }) as PullRequestFile;

const render = (props: Partial<React.ComponentProps<typeof FileTree>> = {}) =>
  renderToStaticMarkup(
    <FileTree
      files={[file("src/a.ts", "VIEWED"), file("src/b.ts", "DISMISSED")]}
      viewed={{ "src/a.ts": "VIEWED", "src/b.ts": "DISMISSED" }}
      current={null}
      onSelect={() => {}}
      {...props}
    />,
  );

describe("FileTree", () => {
  test("checks viewed files and leaves dismissed ones unchecked", () => {
    const html = render({ onToggleViewed: () => {} });
    expect(html).toMatch(
      /aria-checked="true"[^>]*aria-label="Viewed src\/a\.ts"/,
    );
    expect(html).toMatch(
      /aria-checked="false"[^>]*aria-label="Viewed src\/b\.ts"/,
    );
    expect(html).toContain("Changed since last view");
  });

  test("renders no checkbox without onToggleViewed", () => {
    expect(render()).not.toContain('role="checkbox"');
  });

  test("renders the filter input, folder heading, and totals", () => {
    const html = render();
    expect(html).toContain("Filter changed files");
    expect(html).toContain("src");
    expect(html).toContain("+3");
  });

  test("highlights the current file", () => {
    expect(render({ current: "src/a.ts" })).toContain("bg-accent");
  });

  test("renders a root file without a folder heading", () => {
    const html = render({
      files: [file("README.md", "UNVIEWED")],
      viewed: {},
    });
    expect(html).toContain("README.md");
    expect(html).not.toContain("text-[11px]");
  });

  test("says so when no files changed", () => {
    expect(render({ files: [] })).toContain("No changed files match.");
  });
});
