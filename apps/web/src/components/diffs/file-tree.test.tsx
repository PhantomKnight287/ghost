import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { PullRequestFile } from "@/types/pull-request";

import { buildFileTree } from "@/lib/pull-requests/file-tree";

import { FileTree, FileTreeNodes } from "./file-tree";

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

  test("renders a root file without a folder row", () => {
    const html = render({
      files: [file("README.md", "UNVIEWED")],
      viewed: {},
    });
    expect(html).toContain("README.md");
    expect(html).not.toContain("aria-expanded");
  });

  test("starts every folder open, with its files inside", () => {
    const html = render({
      files: [
        file("src/sync/issues.ts", "UNVIEWED"),
        file("src/a.ts", "UNVIEWED"),
      ],
      viewed: {},
    });
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(2);
    expect(html).toContain("issues.ts");
    expect(html.indexOf(">sync<")).toBeLessThan(html.indexOf("issues.ts"));
  });

  test("says so when no files changed", () => {
    expect(render({ files: [] })).toContain("No changed files match.");
  });
});

describe("FileTreeNodes", () => {
  const nodes = buildFileTree(
    [
      { path: "src/sync/issues.ts", additions: 1, deletions: 0 },
      { path: "src/a.ts", additions: 2, deletions: 1 },
    ],
    "",
  );
  const render = (closed: string[]) =>
    renderToStaticMarkup(
      <ul>
        <FileTreeNodes
          nodes={nodes}
          depth={0}
          closed={new Set(closed)}
          onToggleFolder={() => {}}
          viewed={{}}
          current={null}
          onSelect={() => {}}
        />
      </ul>,
    );

  test("a closed folder keeps its row and hides what is inside", () => {
    const html = render(["src/sync"]);
    expect(html).toContain(">sync<");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("issues.ts");
    expect(html).toContain("a.ts");
  });

  test("indents each level further", () => {
    const html = render([]);
    expect(html).toContain("padding-left:8px");
    expect(html).toContain("padding-left:20px");
    expect(html).toContain("padding-left:32px");
  });
});
