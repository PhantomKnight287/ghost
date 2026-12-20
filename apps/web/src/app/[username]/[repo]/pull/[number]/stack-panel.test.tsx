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
      stack={stack()}
      canWrite={false}
      candidates={[]}
      {...props}
    />,
  );

describe("StackPanel", () => {
  test("repeats nothing the stack strip shows: no entry list", () => {
    const html = render({
      canWrite: true,
      candidates: [{ number: 5, title: "Five" }],
    });
    expect(html).not.toContain("Land 1");
    expect(html).not.toContain('href="/alice/app/pull/3"');
  });

  test("is nothing for a viewer who cannot write", () => {
    expect(render({ candidates: [{ number: 5, title: "Five" }] })).toBe("");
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
