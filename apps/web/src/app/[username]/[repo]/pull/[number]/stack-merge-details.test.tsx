import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
  StackMergeDetails,
  stackMergeNote,
  stackMergeSummary,
} from "./stack-merge-details";

type Stack = React.ComponentProps<typeof StackMergeDetails>["stack"];

const included = (
  number: number,
  extra: Partial<Stack["includes"][number]> = {},
) => ({
  number,
  title: `Land ${number}`,
  target: false,
  blockers: [] as Stack["includes"][number]["blockers"],
  ...extra,
});

const stack = (extra: Partial<Stack> = {}): Stack => ({
  stackNumber: 4,
  baseRef: "main",
  includes: [included(1), included(2), included(3, { target: true })],
  above: [],
  groupViolations: [],
  groupBypassed: [],
  ...extra,
});

describe("stackMergeSummary", () => {
  test("has no headline for a clear group, since the stack strip already shows it", () => {
    expect(stackMergeSummary(stack())).toBeNull();
  });

  test("calls the bottom request what it is, and that it merges alone", () => {
    expect(
      stackMergeSummary(
        stack({
          includes: [included(1, { target: true })],
          above: [{ number: 2, title: "Land 2" }],
        }),
      ),
    ).toEqual({
      title: "Bottom of stack #4, merges on its own",
      blocked: false,
    });
  });

  test("calls the last open request the last one", () => {
    expect(
      stackMergeSummary(stack({ includes: [included(3, { target: true })] })),
    ).toBeNull();
  });

  test("names the blocking requests, or counts them past two", () => {
    const blocked = (numbers: number[]) =>
      stackMergeSummary(
        stack({
          includes: [
            ...numbers.map((number) =>
              included(number, { blockers: ["draft"] }),
            ),
            included(9, { target: true }),
          ],
        }),
      );
    expect(blocked([1])).toEqual({
      title: "Merging is blocked by #1",
      blocked: true,
    });
    expect(blocked([1, 2])?.title).toBe("Merging is blocked by #1 and #2");
    expect(blocked([1, 2, 3])?.title).toBe(
      "Merging is blocked by 3 pull requests in this stack",
    );
  });

  test("does not count a draft target, which the draft section says", () => {
    expect(
      stackMergeSummary(
        stack({
          includes: [
            included(1),
            included(3, { target: true, blockers: ["draft"] }),
          ],
        }),
      ),
    ).toBeNull();
  });
});

describe("stackMergeNote", () => {
  test("says beside the merge button what else it merges, in order", () => {
    expect(stackMergeNote(stack())).toBe("Also merges #1 and #2 first.");
    expect(
      stackMergeNote(
        stack({ includes: [included(2), included(3, { target: true })] }),
      ),
    ).toBe("Also merges #2 first.");
  });

  test("has nothing to say for the bottom request, or while something blocks", () => {
    expect(
      stackMergeNote(stack({ includes: [included(1, { target: true })] })),
    ).toBeNull();
    expect(
      stackMergeNote(
        stack({
          includes: [
            included(1, { blockers: ["draft"] }),
            included(3, { target: true }),
          ],
        }),
      ),
    ).toBeNull();
  });
});

describe("StackMergeDetails", () => {
  const render = (value: Stack) =>
    renderToStaticMarkup(
      <StackMergeDetails username="alice" repo="app" stack={value} />,
    );

  test("adds nothing to the headline when nothing blocks, since the strip above already shows the stack", () => {
    expect(render(stack())).toBe("");
  });

  test("lists the group bottom first and marks this request once something blocks", () => {
    const html = render(
      stack({
        includes: [
          included(1, { blockers: ["draft"] }),
          included(2),
          included(3, { target: true }),
        ],
      }),
    );
    expect(html.indexOf("#1")).toBeLessThan(html.indexOf("#2"));
    expect(html.indexOf("#2")).toBeLessThan(html.indexOf("#3"));
    expect(html).toContain('href="/alice/app/pull/1"');
    expect(html).toContain("This request");
  });

  test("says why each blocked request blocks, beside it", () => {
    const html = render(
      stack({
        includes: [
          included(1, { blockers: ["draft"] }),
          included(2, { blockers: ["not_rebased"] }),
          included(3, { target: true }),
        ],
      }),
    );
    expect(html).toContain("is a draft");
    expect(html).toContain("needs rebasing");
  });

  test("says what stays open above the bottom request, and that the next one moves", () => {
    const html = render(
      stack({
        includes: [included(1, { target: true })],
        above: [
          { number: 2, title: "Land 2" },
          { number: 3, title: "Land 3" },
        ],
      }),
    );
    expect(html).toContain("#2 and #3");
    expect(html).toContain("stay open");
    expect(html).toContain("#2 moves onto main");
  });
});
