import { expect, test } from "bun:test";
import { fakeGit } from "../lib/fake-git.ts";
import { testContext } from "../lib/test-context.ts";
import { deleteClosedForkBranches } from "./cleanup.ts";

const fork = (state: "open" | "closed", sha: string, repo = 99) => ({
  state,
  head: { ref: "feat", sha, repo: { id: repo } },
  base: { ref: "main", sha: "m", repo: { id: 1 } },
});
const copy = (state: "open" | "closed", sha: string, ref: string) => ({
  state,
  head: { ref, sha, repo: { id: 1 } },
  base: { ref: "main", sha: "m", repo: { id: 1 } },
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
      "refs/heads/github-pr/8": "h",
      "refs/heads/github-pr/9": "i",
      "refs/heads/github-pr/notes": "n",
    },
    github: { "refs/heads/ghost-pr/7": "g" },
  });
  git.rejects.set("ghost refs/heads/github-pr/6", "protected");
  const ctx = testContext({
    git,
    github: {
      "GET /repos/acme-gh/app/pulls/1": fork("closed", "a"),
      "GET /repos/acme-gh/app/pulls/2": fork("open", "b"),
      "GET /repos/acme-gh/app/pulls/3": fork("closed", "c"),
      "GET /repos/acme-gh/app/pulls/4": fork("closed", "d"),
      "GET /repos/acme-gh/app/pulls/6": fork("closed", "f"),
      "GET /repos/acme-gh/app/pulls/8": fork("closed", "h", 1),
      "GET /repos/acme-gh/app/pulls/9": fork("closed", "i"),
      "GET /repos/acme-gh/app/pulls/70": copy("closed", "g", "ghost-pr/7"),
    },
    ghost: {
      "GET /repos/acme/app/pulls/10": copy("closed", "a", "github-pr/1"),
      "GET /repos/acme/app/pulls/20": copy("open", "b", "github-pr/2"),
      // Left open when its original merged into a base that had diverged.
      "GET /repos/acme/app/pulls/30": copy("open", "c", "github-pr/3"),
      "GET /repos/acme/app/pulls/40": copy("closed", "d", "github-pr/4"),
      "GET /repos/acme/app/pulls/60": copy("closed", "f", "github-pr/6"),
      // #8 is not from a fork, and #9's copy is headed elsewhere: both branches are a person's.
      "GET /repos/acme/app/pulls/80": copy("closed", "h", "github-pr/8"),
      "GET /repos/acme/app/pulls/90": copy("closed", "i", "feat"),
      "GET /repos/acme/app/pulls/7": fork("closed", "g"),
    },
  });
  // #5 was never copied, so its branch may be a person's.
  for (const [ghostId, githubId] of [
    ["10", "1"],
    ["20", "2"],
    ["30", "3"],
    ["40", "4"],
    ["60", "6"],
    ["80", "8"],
    ["90", "9"],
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
    "refs/heads/github-pr/8",
    "refs/heads/github-pr/9",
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
