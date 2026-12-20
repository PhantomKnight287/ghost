import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const navigation = await import("next/navigation");
// Outside the app router there is no router to read.
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ refresh() {} }),
}));

const { MergePanel } = await import("./merge-panel");

type Props = React.ComponentProps<typeof MergePanel>;
type Requirements = NonNullable<Props["requirements"]>;
type Included = NonNullable<Requirements["stack"]>["includes"][number];

const included = (number: number, extra: Partial<Included> = {}): Included => ({
  number,
  title: `Land ${number}`,
  target: false,
  blockers: [],
  ...extra,
});

const requirements = (
  stack: Partial<NonNullable<Requirements["stack"]>> | null,
): Requirements => ({
  violations: [],
  bypassed: [],
  allowedMethods: ["merge", "squash", "rebase"],
  reviewsRequired: false,
  requiredContexts: [],
  stack: stack && {
    stackNumber: 4,
    baseRef: "main",
    above: [],
    includes: [included(1), included(2), included(3, { target: true })],
    groupViolations: [],
    groupBypassed: [],
    ...stack,
  },
});

const render = (props: Partial<Props> = {}) =>
  renderToStaticMarkup(
    <MergePanel
      username="alice"
      repo="app"
      number={3}
      state="open"
      mergeable
      conflicts={[]}
      canMerge
      isAuthor
      mergeCommitSha={null}
      draft={false}
      squash={null}
      reviewers={[]}
      pullRefsBlocked={null}
      checks={null}
      requirements={requirements(null)}
      baseRef="main"
      headRef="c"
      {...props}
    />,
  );

/** Whether the "Merge pull request" button is disabled. */
const mergeDisabled = (html: string) => {
  const button = html
    .split("</button>")
    .find((segment) => segment.includes("Merge pull request"));
  const opening = button?.match(/<button[^>]*>(?![^]*<button)/)?.[0];
  if (!opening) throw new Error("no merge button rendered");
  return /\sdisabled(=|\s|>)/.test(opening);
};

describe("MergePanel for a stacked request", () => {
  test("names the requests a merge lands, in order, linked", () => {
    const html = render({ requirements: requirements({}) });
    expect(html).toContain(
      "Merging lands 3 pull requests on main, bottom first",
    );
    expect(html).toContain('href="/alice/app/pull/1"');
    expect(html).toContain('href="/alice/app/pull/2"');
  });

  test("says nothing about a stack for a request in none", () => {
    expect(render()).not.toContain("stack #");
  });

  test("blocks the merge and names the entry for each kind of blocker", () => {
    for (const [blocker, text] of [
      ["draft", "is a draft"],
      ["closed", "is closed"],
      ["not_rebased", "needs rebasing"],
    ] as const) {
      const html = render({
        requirements: requirements({
          includes: [
            included(1, { blockers: [blocker] }),
            included(3, { target: true }),
          ],
        }),
      });
      expect(html).toContain("Merging is blocked");
      expect(html).toContain(`#1`);
      expect(html).toContain(text);
      expect(mergeDisabled(html)).toBe(true);
    }
  });

  test("blocks on the group's rule violation and shows its message once", () => {
    const violation = {
      ref: "refs/heads/main",
      rulesetId: "rs_1",
      rulesetName: "approvals",
      rule: "pull_request" as const,
      requirement: "approvals" as const,
      message: "1 approving review is required.",
    };
    const html = render({
      requirements: requirements({ groupViolations: [violation] }),
    });
    expect(html.split("1 approving review is required.")).toHaveLength(2);
    expect(mergeDisabled(html)).toBe(true);
  });

  test("does not block a clean group", () => {
    expect(mergeDisabled(render({ requirements: requirements({}) }))).toBe(
      false,
    );
  });

  test("shows no stack line on a merged request", () => {
    const html = render({
      state: "merged",
      mergeCommitSha: "abcdef1234567",
      requirements: requirements({}),
    });
    expect(html).not.toContain("Merging lands");
  });

  test("offers the bypass when only the group's rules allow disjoint methods", () => {
    const methodRefusal = {
      ref: "refs/heads/main",
      rulesetId: "rs_1",
      rulesetName: "methods",
      rule: "pull_request" as const,
      requirement: "merge_method" as const,
      message: "No merge method is allowed.",
    };
    const html = render({
      requirements: {
        ...requirements({ groupBypassed: [methodRefusal] }),
        allowedMethods: [],
      },
    });
    expect(html).toContain("Merge anyway, bypassing ruleset requirements");
  });

  test("says on the bottom request that it merges alone and what stays above", () => {
    const html = render({
      requirements: requirements({
        includes: [included(1, { target: true })],
        above: [{ number: 2, title: "Land 2" }],
      }),
    });
    expect(html).toContain("Bottom of stack #4, merges on its own");
    expect(html).toContain("#2 moves onto main");
  });
});
