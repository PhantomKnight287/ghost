import { describe, expect, test } from "bun:test";

import { buildFileTree, type FileTreeNode } from "./file-tree";

const file = (path: string, additions = 1, deletions = 0) => ({
  path,
  additions,
  deletions,
});

/** The tree as indented lines, folders ending in a slash. */
const outline = (nodes: FileTreeNode[], depth = 0): string[] =>
  nodes.flatMap((node) =>
    node.kind === "file"
      ? [`${"  ".repeat(depth)}${node.name}`]
      : [
          `${"  ".repeat(depth)}${node.name}/`,
          ...outline(node.children, depth + 1),
        ],
  );

describe("buildFileTree", () => {
  test("nests folders, folders before files, each by name", () => {
    const tree = buildFileTree(
      [
        file("README.md"),
        file("src/b.ts"),
        file("src/sync/issues.ts"),
        file("src/a.ts"),
        file("docs/x.md"),
      ],
      "",
    );
    expect(outline(tree)).toEqual([
      "docs/",
      "  x.md",
      "src/",
      "  sync/",
      "    issues.ts",
      "  a.ts",
      "  b.ts",
      "README.md",
    ]);
  });

  test("keeps each file's full path and counts", () => {
    const [folder] = buildFileTree([file("a/x.ts", 3, 2)], "");
    expect(folder).toEqual({
      kind: "folder",
      path: "a",
      name: "a",
      children: [
        {
          kind: "file",
          path: "a/x.ts",
          name: "x.ts",
          additions: 3,
          deletions: 2,
        },
      ],
    });
  });

  test("shows a chain of single folders as one row, keeping the deepest path", () => {
    const tree = buildFileTree(
      [file("apps/sync/api/src/a.ts"), file("apps/sync/api/src/b.ts")],
      "",
    );
    expect(outline(tree)).toEqual(["apps/sync/api/src/", "  a.ts", "  b.ts"]);
    expect(tree[0]).toMatchObject({ path: "apps/sync/api/src" });
  });

  test("stops the chain where a folder holds a file too", () => {
    const tree = buildFileTree([file("a/b/x.ts"), file("a/y.ts")], "");
    expect(outline(tree)).toEqual(["a/", "  b/", "    x.ts", "  y.ts"]);
  });

  test("filters by case-insensitive path, keeping the folders above a match", () => {
    const tree = buildFileTree(
      [file("a/x.ts"), file("a/b/Y.ts"), file("c.ts")],
      "y",
    );
    expect(outline(tree)).toEqual(["a/b/", "  Y.ts"]);
  });

  test("returns nothing when the filter matches nothing", () => {
    expect(buildFileTree([file("a/x.ts")], "zzz")).toEqual([]);
  });
});
