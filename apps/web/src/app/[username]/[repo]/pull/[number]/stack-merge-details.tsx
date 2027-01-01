import { cn } from "cn";

import { Link } from "@/components/link";
import { ThreadStateIcon } from "@/components/thread-state";
import type { components } from "@/lib/api/v1";

type Stack = NonNullable<
  components["schemas"]["MergeRequirementsDTO"]["stack"]
>;
type Included = Stack["includes"][number];

const blockerText = {
  draft: "is a draft; mark it ready for review.",
  closed: "is closed; reopen it or unstack it.",
  not_rebased: "needs rebasing onto the request below it: gh stack rebase.",
} as const;

/** A draft target is already said by the draft section of the merge box. */
const blocking = (entry: Included) =>
  entry.blockers.filter((blocker) => !(entry.target && blocker === "draft"));

const list = (numbers: number[]) =>
  numbers.length === 1
    ? `#${numbers[0]}`
    : `${numbers
        .slice(0, -1)
        .map((number) => `#${number}`)
        .join(", ")} and #${numbers.at(-1)}`;

/** The stack section of the merge box, or null when the stack strip already says all there is: a clear group has nothing to add, and neither has the last open request. It has something when the stack blocks the merge, and for the bottom request, which leaves the rest open. */
export function stackMergeSummary(stack: Stack) {
  const blockers = stack.includes.filter((entry) => blocking(entry).length > 0);
  if (blockers.length > 0)
    return {
      title:
        blockers.length > 2
          ? `Merging is blocked by ${blockers.length} pull requests in this stack`
          : `Merging is blocked by ${list(blockers.map(({ number }) => number))}`,
      blocked: true,
    };
  if (stack.includes.length === 1 && stack.above.length > 0)
    return {
      title: `Bottom of stack #${stack.stackNumber}, merges on its own`,
      blocked: false,
    };
  return null;
}

/** What a clear merge of an upper request takes in besides itself, said beside the button it belongs to. */
export function stackMergeNote(stack: Stack) {
  const lower = stack.includes.filter((entry) => !entry.target);
  const clear = stack.includes.every((entry) => blocking(entry).length === 0);
  return clear && lower.length > 0
    ? `Also merges ${list(lower.map(({ number }) => number))} first.`
    : null;
}

/** What the headline cannot say: for the bottom request, what stays open above it; and once something blocks, the requests in the order they land with what stops each. A clear group needs no list, since the stack strip above the tabs already shows it. */
export function StackMergeDetails({
  username,
  repo,
  stack,
}: {
  username: string;
  repo: string;
  stack: Stack;
}) {
  if (stack.includes.length === 1 && blocking(stack.includes[0]!).length === 0)
    return stack.above.length > 0 ? (
      <p>
        {list(stack.above.map(({ number }) => number))} stay open above it. #
        {stack.above[0]!.number} moves onto {stack.baseRef} once this merges.
      </p>
    ) : null;

  if (stack.includes.every((entry) => blocking(entry).length === 0))
    return null;

  return (
    <ol className="mt-1 flex flex-col gap-1">
      {stack.includes.map((entry) => (
        <li key={entry.number} className="flex items-start gap-2">
          <ThreadStateIcon
            isPullRequest
            state="open"
            className="mt-0.5 size-3.5"
          />
          <span className="min-w-0">
            <Link
              href={`/${username}/${repo}/pull/${entry.number}`}
              className={cn(
                "text-foreground hover:underline",
                entry.target && "font-medium",
              )}
            >
              #{entry.number} {entry.title}
            </Link>
            {entry.target && (
              <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                This request
              </span>
            )}
            {blocking(entry).map((blocker) => (
              <span key={blocker} className="block text-red-600">
                #{entry.number} {blockerText[blocker]}
              </span>
            ))}
          </span>
        </li>
      ))}
    </ol>
  );
}
