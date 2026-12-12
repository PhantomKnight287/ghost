import { afterEach, describe, expect, mock, test } from "bun:test";
import { createRequire } from "node:module";
import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Server rendering never runs effects or keeps state, so a test swaps these in to do both by hand.
// react is CommonJS, so its exports can be wrapped before the component under test is imported.
const react = createRequire(import.meta.url)("react") as typeof React;
const real = { ...react };
let hooks: Record<string, ((...args: unknown[]) => unknown) | undefined> = {};
for (const name of ["useState", "useRef", "useEffect"] as const) {
  (react as Record<string, unknown>)[name] = (...args: unknown[]) =>
    (hooks[name] ?? (real[name] as (...a: unknown[]) => unknown))(...args);
}

// bun's module mocks are process-wide, so keep every other export the real one.
const pierre = await import("@pierre/diffs/react");
const diffProps: { options: Record<string, unknown> }[] = [];
mock.module("@pierre/diffs/react", () => ({
  ...pierre,
  PatchDiff: (props: { options: Record<string, unknown> }) => {
    diffProps.push(props);
    return <div data-patch-diff />;
  },
}));

const { FileDiffs } = await import("./file-diffs");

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

async function renderLoaded(
  element: React.ReactElement,
  patch: string,
  requested: URL[],
) {
  const slots: unknown[] = [];
  let next = 0;
  hooks = {
    useState: ((initial: unknown) => {
      const slot = next++;
      if (!(slot in slots))
        slots[slot] = typeof initial === "function" ? initial() : initial;
      return [
        slots[slot],
        (value: unknown) => {
          slots[slot] = value;
        },
      ];
    }) as never,
    useRef: (() => ({ current: {} })) as never,
    useEffect: ((effect: () => void) => {
      effect();
    }) as never,
  };
  globalThis.IntersectionObserver = class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe() {
      this.callback([{ isIntersecting: true }]);
    }
    disconnect() {}
  } as never;
  globalThis.fetch = mock(async (url: URL) => {
    requested.push(url);
    return new Response(patch);
  }) as never;

  renderToStaticMarkup(element);
  await new Promise((resolve) => setTimeout(resolve));
  next = 0;
  return renderToStaticMarkup(element);
}

describe("FileDiffs options", () => {
  const patchUrl = "https://api.ghost.test/patch";
  const files = [{ status: "M", path: "src/a.ts" }];

  afterEach(() => {
    hooks = {};
    diffProps.length = 0;
  });

  test("without the new props, renders as the compare page does today", async () => {
    const requested: URL[] = [];
    await renderLoaded(
      <FileDiffs patchUrl={patchUrl} files={files} />,
      "diff --git a/a b/a",
      requested,
    );

    expect(diffProps.at(-1)?.options).toMatchObject({ diffStyle: "split" });
    expect(diffProps.at(-1)?.options.collapsed).toBeUndefined();
    expect(requested[0].searchParams.has("whitespace")).toBe(false);
  });

  test("renders unified when asked", async () => {
    await renderLoaded(
      <FileDiffs patchUrl={patchUrl} files={files} diffStyle="unified" />,
      "diff --git a/a b/a",
      [],
    );

    expect(diffProps.at(-1)?.options).toMatchObject({ diffStyle: "unified" });
  });

  test("collapses the files it is told to", async () => {
    await renderLoaded(
      <FileDiffs
        patchUrl={patchUrl}
        files={files}
        collapsed={{ "src/a.ts": true }}
      />,
      "diff --git a/a b/a",
      [],
    );

    expect(diffProps.at(-1)?.options).toMatchObject({ collapsed: true });
  });

  test("adds whitespace=ignore to the patch URL", async () => {
    const requested: URL[] = [];
    await renderLoaded(
      <FileDiffs patchUrl={patchUrl} files={files} ignoreWhitespace />,
      "diff --git a/a b/a",
      requested,
    );

    expect(requested[0].searchParams.get("whitespace")).toBe("ignore");
    expect(requested[0].searchParams.get("path")).toBe("src/a.ts");
  });

  test('shows "Whitespace-only change" for an empty patch', async () => {
    const html = await renderLoaded(
      <FileDiffs
        patchUrl={patchUrl}
        files={files}
        headers={{ "src/a.ts": <i>head</i> }}
        headerActions={{ "src/a.ts": <b>act</b> }}
      />,
      "",
      [],
    );

    expect(html).toContain("Whitespace-only change");
    expect(html).toContain("src/a.ts");
    expect(html).toContain("<i>head</i>");
    expect(html).toContain("<b>act</b>");
    expect(diffProps).toHaveLength(0);
  });

  test("passes header and actions to the diff header", async () => {
    await renderLoaded(
      <FileDiffs
        patchUrl={patchUrl}
        files={files}
        headers={{ "src/a.ts": <i>head</i> }}
        headerActions={{ "src/a.ts": <b>act</b> }}
      />,
      "diff --git a/a b/a",
      [],
    );

    const rendered = renderToStaticMarkup(
      <>
        {(
          diffProps.at(-1) as unknown as {
            renderHeaderMetadata: () => React.ReactNode;
          }
        ).renderHeaderMetadata()}
      </>,
    );
    expect(rendered).toBe("<i>head</i><b>act</b>");
  });
});
