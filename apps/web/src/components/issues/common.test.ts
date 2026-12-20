import { describe, expect, it } from "bun:test";

import type { IssueTimelineItem } from "@/types/issue";
import { commitRunAt, eventDescription } from "./common";

const event = (id: string, type: string, actorUsername = "ada") =>
  ({
    kind: "event",
    id,
    event: { id, type, actorUsername },
  }) as unknown as IssueTimelineItem;
const comment = (id: string) =>
  ({ kind: "comment", id }) as unknown as IssueTimelineItem;

const ids = (run: ReturnType<typeof commitRunAt>) =>
  run?.map((commit) => commit.id) ?? null;

describe("commitRunAt", () => {
  const items = [
    event("opened", "opened"),
    event("a", "committed"),
    event("b", "committed"),
    event("c", "committed", "grace"),
    comment("said"),
    event("d", "committed"),
  ];

  it("gathers one person's commits in a row into the block that starts them", () => {
    expect(ids(commitRunAt(items, 1))).toEqual(["a", "b"]);
    expect(ids(commitRunAt(items, 3))).toEqual(["c"]);
    expect(ids(commitRunAt(items, 5))).toEqual(["d"]);
  });

  it("leaves nothing to render for a commit that continues the block before it", () => {
    expect(commitRunAt(items, 2)).toBeNull();
  });
});

describe("eventDescription", () => {
  const described = (type: string) =>
    eventDescription(
      {
        type,
        labelName: null,
        assigneeUsername: null,
        oldTitle: null,
        newTitle: null,
      },
      "pull request",
    );

  it("says a push deleted the head branch", () => {
    expect(described("head_ref_deleted")).toBe("deleted the head branch");
  });

  it("says a push deleted the base branch, and that the base then changed by itself", () => {
    expect(described("base_ref_deleted")).toBe("deleted the base branch");
    expect(described("automatic_base_change_succeeded")).toBe(
      "changed the base branch automatically",
    );
  });

  it("names the merge", () => {
    expect(described("merged")).toBe("merged this pull request");
  });

  describe("stack events", () => {
    const withDetails = (
      type: string,
      details: { stackNumber?: number; from?: string; to?: string } | null,
    ) =>
      eventDescription(
        {
          type,
          labelName: null,
          assigneeUsername: null,
          oldTitle: null,
          newTitle: null,
          details,
        },
        "pull request",
      );

    it("names the stack a request joined or left", () => {
      expect(withDetails("added_to_stack", { stackNumber: 4 })).toBe(
        "added this pull request to stack #4",
      );
      expect(withDetails("removed_from_stack", { stackNumber: 4 })).toBe(
        "removed this pull request from stack #4",
      );
    });

    it("still reads without the stack's number", () => {
      expect(withDetails("added_to_stack", null)).toBe(
        "added this pull request to a stack",
      );
    });

    it("names both branches of a base change", () => {
      expect(withDetails("base_ref_changed", { from: "a", to: "main" })).toBe(
        "changed the base branch from a to main",
      );
      expect(withDetails("base_ref_changed", null)).toBe(
        "changed the base branch",
      );
    });
  });
});
