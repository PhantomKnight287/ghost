import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { StackBadge } from "./stack-badge";

describe("StackBadge", () => {
  test("reads as the position and size, and says in full what it is", () => {
    const html = renderToStaticMarkup(
      <StackBadge stack={{ number: 4, size: 3, position: 2 }} />,
    );
    expect(html).toContain("2/3");
    expect(html).toContain("Stack #4, pull request 2 of 3");
  });

  test("is nothing for a request in no stack", () => {
    expect(renderToStaticMarkup(<StackBadge stack={null} />)).toBe("");
  });
});
