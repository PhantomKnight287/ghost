import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const navigation = await import("next/navigation");
// Outside the app router there is no router to read, so a writer's controls get a stub one.
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ refresh() {} }),
}));

const { StackPanel } = await import("./stack-panel");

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

const stack = (entries = [entry(1), entry(2), entry(3)]) => ({
  number: 4,
  baseRef: "main",
  open: true,
  entries,
});

const render = (props: Partial<React.ComponentProps<typeof StackPanel>> = {}) =>
  renderToStaticMarkup(
    <StackPanel
      username="alice"
      repo="app"
      current={2}
      stack={stack()}
      canWrite={false}
      candidates={[]}
      {...props}
    />,
  );

describe("StackPanel", () => {
  test("lists the entries in position order, each linked to its request", () => {
    const html = render();
    expect(html.indexOf("Land 1")).toBeLessThan(html.indexOf("Land 2"));
    expect(html.indexOf("Land 2")).toBeLessThan(html.indexOf("Land 3"));
    expect(html).toContain('href="/alice/app/pull/3"');
  });

  test("marks the current entry", () => {
    const html = render();
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(
      /aria-current="page"[^>]*href="\/alice\/app\/pull\/2"/,
    );
  });

  test("labels a draft and a closed entry, and shows a merged one as merged", () => {
    const html = render({
      stack: stack([
        entry(1, { merged: true }),
        entry(2, { draft: true }),
        entry(3, { state: "closed" }),
      ]),
    });
    expect(html).toContain("Draft");
    expect(html).toContain("Closed");
    expect(html).toContain("Merged");
  });

  test("offers no changes to a viewer who cannot write", () => {
    const html = render({
      candidates: [{ number: 5, title: "Five" }],
    });
    expect(html).not.toContain("Unstack");
    expect(html).not.toContain("Add a request");
  });

  test("offers to unstack, and to add the candidates, to a writer", () => {
    const html = render({
      canWrite: true,
      candidates: [{ number: 5, title: "Five" }],
    });
    expect(html).toContain("Unstack");
    expect(html).toContain("Add a request");
  });

  test("offers no adding when the stack is complete or nothing could go on top", () => {
    expect(render({ canWrite: true })).not.toContain("Add a request");
    expect(
      render({
        canWrite: true,
        candidates: [{ number: 5, title: "Five" }],
        stack: { ...stack(), open: false },
      }),
    ).not.toContain("Add a request");
  });

  test("offers no unstacking once every entry is merged", () => {
    const html = render({
      canWrite: true,
      stack: {
        ...stack([entry(1, { merged: true }), entry(2, { merged: true })]),
        open: false,
      },
    });
    expect(html).not.toContain("Unstack");
  });
});
