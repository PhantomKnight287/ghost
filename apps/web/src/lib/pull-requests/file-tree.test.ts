import { describe, expect, test } from "bun:test";

import { buildFileTree } from "./file-tree";

const file = (path: string) => ({ path, additions: 1, deletions: 2 });

describe("buildFileTree", () => {
  test("groups files by directory, root first, sorted by name", () => {
    const tree = buildFileTree(
      [file("b.ts"), file("a/y.ts"), file("a/x.ts")],
      "",
    );
    expect(tree.map((folder) => folder.path)).toEqual(["", "a"]);
    expect(tree[1].files.map((f) => f.name)).toEqual(["x.ts", "y.ts"]);
    expect(tree[1].files[0]).toEqual({
      path: "a/x.ts",
      name: "x.ts",
      additions: 1,
      deletions: 2,
    });
  });

  test("filters by case-insensitive path substring and drops empty folders", () => {
    const tree = buildFileTree(
      [file("a/x.ts"), file("a/y.ts"), file("b.ts")],
      "Y",
    );
    expect(tree.map((folder) => folder.path)).toEqual(["a"]);
    expect(tree[0].files.map((f) => f.path)).toEqual(["a/y.ts"]);
  });

  test("returns nothing when the filter matches nothing", () => {
    expect(buildFileTree([file("a/x.ts")], "zzz")).toEqual([]);
  });
});
