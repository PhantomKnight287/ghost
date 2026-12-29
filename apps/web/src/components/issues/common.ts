import { z } from "zod";

import type { IssueTimelineItem } from "@/types/issue";

export const issueStates = ["open", "closed"] as const;
export const issueFilters = [...issueStates, "all"] as const;

export type IssueState = (typeof issueStates)[number];
export type IssueFilter = (typeof issueFilters)[number];

export const issueSorts = ["created", "updated", "comments"] as const;
export type IssueSort = (typeof issueSorts)[number];

/** Everything people wrote in a thread: its comments, reviews and line comments. */
export function timelineTexts(items: IssueTimelineItem[]) {
  return items.flatMap((item) => {
    if (item.kind === "comment") return [item.body];
    if (item.kind !== "review") return [];
    return [
      item.body,
      ...item.comments.flatMap(({ body, replies }) => [
        body,
        ...replies.map((reply) => reply.body),
      ]),
    ];
  });
}

/** The longest body an issue takes, as on GitHub. */
export const MAX_ISSUE_BODY = 20000;

export const createIssueSchema = z.object({
  title: z
    .string()
    .min(1, "Enter a title.")
    .max(200, "Titles are limited to 200 characters."),
  body: z
    .string()
    .max(
      MAX_ISSUE_BODY,
      `Descriptions are limited to ${MAX_ISSUE_BODY} characters.`,
    )
    .optional(),
  labels: z.array(z.string()).max(20).optional(),
  assignees: z.array(z.string()).max(10).optional(),
});

export type CreateIssueInput = z.infer<typeof createIssueSchema>;

export const createLabelSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a name.")
    .max(50, "Names are limited to 50 characters."),
  description: z
    .string()
    .max(100, "Descriptions are limited to 100 characters.")
    .optional(),
  color: z
    .string()
    .regex(/^[0-9a-fA-F]{6}$/, "Use 6 hex characters, e.g. d73a4a."),
});

export type CreateLabelInput = z.infer<typeof createLabelSchema>;

// `null` clears the description, which is why it is not just `.optional()`.
export const updateLabelSchema = createLabelSchema.extend({
  description: createLabelSchema.shape.description.unwrap().nullable(),
});

const stackName = (number?: number) =>
  number === undefined ? "a stack" : `stack #${number}`;

/** What happened, without who did it: the timeline links the actor in front of it. */
export function eventDescription(
  event: {
    type: string;
    labelName: string | null;
    assigneeUsername: string | null;
    assigneeName: string | null;
    oldTitle: string | null;
    newTitle: string | null;
    details?: { stackNumber?: number; from?: string; to?: string } | null;
  },
  noun: "issue" | "pull request" = "issue",
): string {
  switch (event.type) {
    case "opened":
      return `opened this ${noun}`;
    case "closed":
      return `closed this ${noun}`;
    case "reopened":
      return `reopened this ${noun}`;
    case "merged":
      return `merged this ${noun}`;
    case "ready_for_review":
      return `marked this ${noun} as ready for review`;
    case "converted_to_draft":
      return `marked this ${noun} as a draft`;
    case "head_ref_deleted":
      return "deleted the head branch";
    case "base_ref_deleted":
      return "deleted the base branch";
    case "automatic_base_change_succeeded":
      return "changed the base branch automatically";
    case "added_to_stack":
      return `added this ${noun} to ${stackName(event.details?.stackNumber)}`;
    case "removed_from_stack":
      return `removed this ${noun} from ${stackName(event.details?.stackNumber)}`;
    case "base_ref_changed":
      return event.details?.from && event.details.to
        ? `changed the base branch from ${event.details.from} to ${event.details.to}`
        : "changed the base branch";
    case "renamed":
      return `renamed this ${noun}`;
    case "edited":
      return `edited the description`;
    case "labeled":
      return `added the “${event.labelName ?? "unknown"}” label`;
    case "unlabeled":
      return `removed the “${event.labelName ?? "unknown"}” label`;
    case "pinned":
      return `pinned this ${noun}`;
    case "unpinned":
      return `unpinned this ${noun}`;
    case "assigned":
      return `assigned ${event.assigneeName ?? event.assigneeUsername ?? "someone"}`;
    case "unassigned":
      return `unassigned ${event.assigneeName ?? event.assigneeUsername ?? "someone"}`;
    default:
      return `updated this ${noun}`;
  }
}

type TimelineEvent = Extract<IssueTimelineItem, { kind: "event" }>["event"];

/** The events of `type` one person made in a row, starting at `index`, which read as one block; null for one that continues the block before it. */
export function eventRunAt(
  items: IssueTimelineItem[],
  index: number,
  type: TimelineEvent["type"],
): TimelineEvent[] | null {
  const item = items[index];
  if (item?.kind !== "event") return null;
  const continues = (other: IssueTimelineItem | undefined) =>
    other?.kind === "event" &&
    other.event.type === type &&
    other.event.actorUsername === item.event.actorUsername;
  if (continues(items[index - 1])) return null;

  const run: TimelineEvent[] = [];
  for (let at = index; continues(items[at]); at++) {
    const next = items[at];
    if (next.kind === "event") run.push(next.event);
  }
  return run;
}
