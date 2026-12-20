import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { StackStrip } from "./stack-strip";

const entry = (
  number: number,
  extra: Partial<{
    state: "open" | "closed";
    merged: boolean;
    draft: boolean;
  }> = {},
) => ({
  number,
  title: `Land ${number}`,
  state: "open" as const,
  merged: false,
  draft: false,
  authorUsername: "alice",
  baseRef: "main",
  headRef: `b${number}`,
  position: number,
  ...extra,
});

const render = (props: Partial<React.ComponentProps<typeof StackStrip>> = {}) =>
  renderToStaticMarkup(
    <StackStrip
      username="alice"
      repo="app"
      current={2}
      stack={{
        number: 4,
        baseRef: "main",
        open: true,
        entries: [entry(1), entry(2), entry(3)],
      }}
      {...props}
    />,
  );

describe("StackStrip", () => {
  test("runs from the base branch up through every request, each a link", () => {
    const html = render();
    expect(html.indexOf("main")).toBeLessThan(html.indexOf("#1"));
    expect(html.indexOf("#1")).toBeLessThan(html.indexOf("#2"));
    expect(html.indexOf("#2")).toBeLessThan(html.indexOf("#3"));
    expect(html).toContain('href="/alice/app/pull/3"');
  });

  test("names the stack and where this request sits", () => {
    const html = render();
    expect(html).toContain("Stack #4");
    expect(html).toContain("2 of 3");
  });

  test("marks only the current request", () => {
    const html = render();
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(
      /aria-current="page"[^>]*href="\/alice\/app\/pull\/2"/,
    );
  });

  test("tells a draft, a closed and a merged request apart without opening them", () => {
    const html = render({
      stack: {
        number: 4,
        baseRef: "main",
        open: true,
        entries: [
          entry(1, { merged: true }),
          entry(2, { draft: true }),
          entry(3, { state: "closed" }),
        ],
      },
    });
    expect(html).toContain("Land 1 (merged)");
    expect(html).toContain("Land 2 (draft)");
    expect(html).toContain("Land 3 (closed)");
  });
});
