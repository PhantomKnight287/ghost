import { describe, expect, it } from "bun:test";

import type { IssueTimelineItem } from "@/types/issue";
import {
  canAddToStack,
  reviewerRows,
  stackCandidates,
  stackPosition,
  titleFromBranch,
} from "./common";

describe("titleFromBranch", () => {
  it("turns the branch's last segment into a sentence", () => {
    expect(titleFromBranch("alice:feat/add-rate_limiter")).toBe(
      "Add rate limiter",
    );
    expect(titleFromBranch("fix-login")).toBe("Fix login");
    expect(titleFromBranch("")).toBe("");
  });
});

describe("reviewerRows", () => {
  const review = (authorUsername: string, state: string | null) =>
    ({
      kind: "review",
      id: `${authorUsername}-${state}`,
      authorUsername,
      authorImage: null,
      state,
    }) as unknown as IssueTimelineItem;
  const comment = { kind: "comment", id: "c" } as unknown as IssueTimelineItem;
  const requested = (username: string, asCodeOwner = false) => ({
    id: username,
    username,
    name: null,
    image: null,
    asCodeOwner,
  });
  const states = (rows: ReturnType<typeof reviewerRows>) =>
    rows.map((row) => [row.username, row.state]);

  it("lists each person once: a pending request over a verdict, a verdict over a comment", () => {
    const rows = reviewerRows({
      requested: [requested("grace", true), requested("linus")],
      verdicts: [
        { username: "ada", image: null, state: "approved" },
        { username: "grace", image: null, state: "changes_requested" },
      ],
      timeline: [
        comment,
        review("ada", "commented"),
        review("ken", "commented"),
        review("grace", "changes_requested"),
      ],
      author: "dennis",
    });

    expect(states(rows)).toEqual([
      ["ada", "approved"],
      ["ken", "commented"],
      ["grace", "pending"],
      ["linus", "pending"],
    ]);
    expect(rows.find((row) => row.username === "grace")?.asCodeOwner).toBe(
      true,
    );
  });

  it("leaves out the author and reviews still pending", () => {
    const rows = reviewerRows({
      requested: [],
      verdicts: [],
      timeline: [review("dennis", "commented"), review("ada", null)],
      author: "dennis",
    });

    expect(rows).toEqual([]);
  });
});

describe("stackPosition", () => {
  it("reads as where the request sits in its stack", () => {
    expect(stackPosition({ size: 3, position: 2 })).toBe("2 of 3");
  });

  it("is null for a request in no stack", () => {
    expect(stackPosition(null)).toBeNull();
  });
});

describe("stackCandidates", () => {
  const side = (ref: string, slug: string | null = "app") => ({
    ref,
    username: slug && "alice",
    slug,
  });
  const pull = (
    number: number,
    head: string,
    base: string,
    extra: Partial<{
      stack: { size: number; position: number } | null;
      headSlug: string | null;
    }> = {},
  ) => ({
    number,
    title: `Land ${number}`,
    stack: extra.stack ?? null,
    head: side(head, extra.headSlug === undefined ? "app" : extra.headSlug),
    base: side(base),
  });
  const current = { number: 2, head: side("b"), base: side("a") };

  it("offers open, unstacked requests of this repository based on the top branch", () => {
    expect(
      stackCandidates([pull(3, "c", "b"), pull(4, "d", "main")], {
        top: "b",
        stackBase: null,
        current,
      }),
    ).toEqual([{ number: 3, title: "Land 3" }]);
  });

  it("leaves out the request itself, ones already stacked and ones from a fork", () => {
    expect(
      stackCandidates(
        [
          pull(2, "c", "b"),
          pull(3, "c", "b", { stack: { size: 2, position: 1 } }),
          pull(4, "d", "b", { headSlug: "app-fork" }),
          pull(5, "e", "b", { headSlug: null }),
        ],
        { top: "b", stackBase: null, current },
      ),
    ).toEqual([]);
  });

  it("leaves out a request whose head is the stack's own base", () => {
    expect(
      stackCandidates([pull(3, "main", "b")], {
        top: "b",
        stackBase: "main",
        current,
      }),
    ).toEqual([]);
  });

  it("leaves out a request whose head is the first request's own base", () => {
    expect(
      stackCandidates([pull(3, "a", "b")], {
        top: "b",
        stackBase: null,
        current,
      }),
    ).toEqual([]);
  });

  it("offers nothing on a request that is itself from a fork", () => {
    expect(
      stackCandidates([pull(3, "c", "b")], {
        top: "b",
        stackBase: null,
        current: { ...current, head: side("b", "app-fork") },
      }),
    ).toEqual([]);
  });
});

describe("canAddToStack", () => {
  it("needs write access", () => {
    expect(
      canAddToStack({ canWrite: false, stackOpen: null, state: "open" }),
    ).toBe(false);
  });

  it("starts a stack only from an open request", () => {
    expect(
      canAddToStack({ canWrite: true, stackOpen: null, state: "open" }),
    ).toBe(true);
    expect(
      canAddToStack({ canWrite: true, stackOpen: null, state: "merged" }),
    ).toBe(false);
  });

  it("extends a stack that is open, whichever of its requests is viewed", () => {
    expect(
      canAddToStack({ canWrite: true, stackOpen: true, state: "merged" }),
    ).toBe(true);
    expect(
      canAddToStack({ canWrite: true, stackOpen: false, state: "open" }),
    ).toBe(false);
  });
});
