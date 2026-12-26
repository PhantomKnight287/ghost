import { describe, expect, mock, test } from "bun:test";
import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// bun's module mocks are process-wide, so keep every other export the real one.
const pierre = await import("@pierre/diffs/react");
const diffProps: Record<string, unknown>[] = [];
mock.module("@pierre/diffs/react", () => ({
  ...pierre,
  PatchDiff: (props: Record<string, unknown>) => {
    diffProps.push(props);
    return <div data-patch-diff />;
  },
}));

const { FileDiff, FileDiffs, isMultiLine, ownEntry, patchRequestUrl } =
  await import("./file-diffs");

const before = "a".repeat(40);
const after = "b".repeat(40);

const render = (submodule: { from: string | null; to: string | null }) =>
  renderToStaticMarkup(
    <FileDiffs
      patchUrl="https://api.ghost.test/patch"
      files={[{ status: "M", path: "vendor/lib", submodule }]}
    />,
  );

describe("FileDiffs", () => {
  test("states a moved submodule as the commits on each side", () => {
    expect(render({ from: before, to: after })).toContain(
      "Subproject commit aaaaaaa…bbbbbbb",
    );
  });

  test("states an added submodule by its new commit", () => {
    expect(render({ from: null, to: after })).toContain(
      "Subproject commit bbbbbbb added",
    );
  });

  test("states a removed submodule by its old commit", () => {
    expect(render({ from: before, to: null })).toContain(
      "Subproject commit aaaaaaa removed",
    );
  });
});

describe("ownEntry", () => {
  test("reads a path's own entry", () => {
    expect(ownEntry({ "a.ts": 1 }, "a.ts")).toBe(1);
    expect(ownEntry(undefined, "a.ts")).toBeUndefined();
  });

  test("never reads an inherited one", () => {
    expect(ownEntry({}, "__proto__")).toBeUndefined();
    expect(ownEntry({}, "constructor")).toBeUndefined();
  });
});

describe("isMultiLine", () => {
  test("is a range over more than one line", () => {
    expect(isMultiLine({ start: 3, end: 5, side: "additions" })).toBe(true);
    expect(
      isMultiLine({
        start: 3,
        end: 3,
        side: "deletions",
        endSide: "additions",
      }),
    ).toBe(true);
  });

  test("is not a single clicked line", () => {
    expect(isMultiLine({ start: 3, end: 3, side: "additions" })).toBe(false);
    expect(
      isMultiLine({
        start: 3,
        end: 3,
        side: "additions",
        endSide: "additions",
      }),
    ).toBe(false);
  });
});

describe("patchRequestUrl", () => {
  const patchUrl = "https://api.ghost.test/patch";

  test("asks for one path and leaves whitespace alone by default", () => {
    const url = patchRequestUrl(patchUrl, "src/a.ts");

    expect(url.searchParams.get("path")).toBe("src/a.ts");
    expect(url.searchParams.has("whitespace")).toBe(false);
  });

  test("adds whitespace=ignore when ignoring whitespace", () => {
    const url = patchRequestUrl(patchUrl, "src/a.ts", true);

    expect(url.searchParams.get("whitespace")).toBe("ignore");
    expect(url.searchParams.get("path")).toBe("src/a.ts");
  });
});

describe("FileDiff", () => {
  const file = { status: "M", path: "src/a.ts" };
  const options = { diffStyle: "split" } as const;
  const show = (props: Partial<React.ComponentProps<typeof FileDiff>> = {}) => {
    diffProps.length = 0;
    return renderToStaticMarkup(
      <FileDiff file={file} options={options} {...props} />,
    );
  };

  test("renders the patch with the options it is given", () => {
    const html = show({
      patch: "diff --git a/a b/a",
      options: { diffStyle: "unified", collapsed: true },
    });

    expect(html).toContain("data-patch-diff");
    expect(diffProps.at(-1)).toMatchObject({
      patch: "diff --git a/a b/a",
      options: { diffStyle: "unified", collapsed: true },
    });
  });

  test("lays header and actions out in one row in the diff header", () => {
    show({
      patch: "diff --git a/a b/a",
      header: <i>head</i>,
      headerActions: <b>act</b>,
    });

    const renderHeader = diffProps.at(-1)
      ?.renderHeaderMetadata as () => React.ReactNode;
    expect(renderToStaticMarkup(<>{renderHeader()}</>)).toMatch(
      /^<span class="[^"]*\bflex\b[^"]*\bitems-center\b[^"]*"><i>head<\/i><b>act<\/b><\/span>$/,
    );
  });

  test("passes annotations to the diff and renders their metadata", () => {
    show({
      patch: "diff --git a/a b/a",
      annotations: [{ side: "additions", lineNumber: 1, metadata: "note" }],
    });

    const props = diffProps.at(-1) as {
      lineAnnotations: unknown[];
      renderAnnotation: (annotation: { metadata: string }) => string;
    };
    expect(props.lineAnnotations).toHaveLength(1);
    expect(props.renderAnnotation({ metadata: "note" })).toBe("note");
  });

  test("hands the diff an empty list once a file has no annotations, so the last one is cleared", () => {
    show({ patch: "diff --git a/a b/a" });

    expect(diffProps.at(-1)?.lineAnnotations).toEqual([]);
  });

  test("shows a skeleton until the patch arrives", () => {
    const html = show({ header: <i>head</i> });

    expect(html).toContain("src/a.ts");
    expect(html).toContain("<i>head</i>");
    expect(html).toContain('data-slot="skeleton"');
    expect(diffProps).toHaveLength(0);
  });

  test("says when the diff could not be loaded", () => {
    expect(show({ failed: "error" })).toContain("Could not load this diff.");
  });

  test("asks for a reload once the pull request has moved on", () => {
    expect(show({ failed: "moved" })).toContain("Reload the page");
  });

  test("calls an empty patch a whitespace-only change when ignoring whitespace", () => {
    expect(show({ patch: "", ignoreWhitespace: true })).toContain(
      "Whitespace-only change",
    );
  });

  test("otherwise shows an empty patch as having nothing to show", () => {
    const html = show({ patch: "" });

    expect(html).toContain("No changes to show");
    expect(html).not.toContain("Whitespace-only change");
  });

  test("states a binary file without a diff", () => {
    expect(show({ file: { ...file, binary: true } })).toContain(
      "Binary file not shown",
    );
  });
});
