import { expect, test } from "bun:test";
import { fakeGit } from "../lib/fake-git.ts";
import { testContext } from "../lib/test-context.ts";
import { deleteClosedForkBranches } from "./cleanup.ts";

const pull = (state: "open" | "closed", sha: string) => ({
  state,
  head: { sha },
});

test("only branches both of whose pull requests closed, still at the fork's head, are deleted", async () => {
  const git = fakeGit({
    ghost: {
      "refs/heads/main": "m",
      "refs/heads/github-pr/1": "a",
      "refs/heads/github-pr/2": "b",
      "refs/heads/github-pr/3": "c",
      "refs/heads/github-pr/4": "pushed-by-a-person",
      "refs/heads/github-pr/5": "e",
      "refs/heads/github-pr/6": "f",
      "refs/heads/github-pr/notes": "n",
    },
    github: { "refs/heads/ghost-pr/7": "g" },
  });
  git.rejects.set("ghost refs/heads/github-pr/6", "protected");
  const ctx = testContext({
    git,
    github: {
      "GET /repos/acme-gh/app/pulls/1": pull("closed", "a"),
      "GET /repos/acme-gh/app/pulls/2": pull("open", "b"),
      "GET /repos/acme-gh/app/pulls/3": pull("closed", "c"),
      "GET /repos/acme-gh/app/pulls/4": pull("closed", "d"),
      "GET /repos/acme-gh/app/pulls/6": pull("closed", "f"),
      "GET /repos/acme-gh/app/pulls/70": pull("closed", "g"),
    },
    ghost: {
      "GET /repos/acme/app/pulls/10": pull("closed", "a"),
      "GET /repos/acme/app/pulls/20": pull("open", "b"),
      // Left open when its original merged into a base that had diverged.
      "GET /repos/acme/app/pulls/30": pull("open", "c"),
      "GET /repos/acme/app/pulls/40": pull("closed", "d"),
      "GET /repos/acme/app/pulls/60": pull("closed", "f"),
      "GET /repos/acme/app/pulls/7": pull("closed", "g"),
    },
  });
  // #5 was never copied, so its branch may be a person's.
  for (const [ghostId, githubId] of [
    ["10", "1"],
    ["20", "2"],
    ["30", "3"],
    ["40", "4"],
    ["60", "6"],
    ["7", "70"],
  ] as const)
    await ctx.store.saveLink({
      syncId: ctx.sync.id,
      kind: "pull",
      ghostId,
      ghostRestId: null,
      githubId,
    });
  await deleteClosedForkBranches(ctx);
  expect([...git.repos.ghost.keys()]).toEqual([
    "refs/heads/main",
    "refs/heads/github-pr/2",
    "refs/heads/github-pr/3",
    "refs/heads/github-pr/4",
    "refs/heads/github-pr/5",
    "refs/heads/github-pr/6",
    "refs/heads/github-pr/notes",
  ]);
  expect(git.repos.github.size).toBe(0);
  expect(ctx.store.activity.map((a) => a.summary)).toEqual([
    "Deleted ghost-pr/7 at g, as Ghost pull request #7 is closed",
    "Deleted github-pr/1 at a, as GitHub pull request #1 is closed",
    "Kept github-pr/4 on Ghost",
    "Kept github-pr/6 on Ghost",
    "Fork branch cleanup finished: 2 deleted",
  ]);
});
