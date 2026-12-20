import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const navigation = await import("next/navigation");
// Outside the app router there is no router to read.
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ refresh() {} }),
}));

const { StackWith } = await import("./stack-with");

const render = (candidates: { number: number; title: string }[]) =>
  renderToStaticMarkup(
    <StackWith
      username="alice"
      repo="app"
      number={2}
      candidates={candidates}
    />,
  );

describe("StackWith", () => {
  test("offers each request that sits on this one", () => {
    const html = render([
      { number: 3, title: "Three" },
      { number: 4, title: "Four" },
    ]);
    expect(html).toContain("Stack with");
    expect(html).toContain("#3 Three");
    expect(html).toContain("#4 Four");
  });

  test("shows nothing when no request sits on this one", () => {
    expect(render([])).toBe("");
  });
});
