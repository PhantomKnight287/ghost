import { expect, test } from "bun:test";
import { fakeGit } from "../lib/fake-git.ts";
import { testContext } from "../lib/test-context.ts";
import { RateLimitedError } from "../rest.ts";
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

const pulls = (repo: string, owner: string, branch: string) => ({
  head: `GET /repos/${repo}/pulls?state=open&head=${owner}:${branch}`,
  base: `GET /repos/${repo}/pulls?state=open&base=${branch}`,
});
/** No open pull request on Ghost into or from github-pr/<n>. */
const unused = (...numbers: number[]) =>
  Object.fromEntries(
    numbers.flatMap((n) => {
      const { head, base } = pulls("acme/app", "acme", `github-pr/${n}`);
      return [
        [head, []],
        [base, []],
      ];
    }),
  );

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
      [pulls("acme-gh/app", "acme-gh", "ghost-pr/7").head]: [],
      [pulls("acme-gh/app", "acme-gh", "ghost-pr/7").base]: [],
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
      ...unused(1, 2, 3, 4, 6, 8, 9),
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

/** GitHub fork pull requests #1 and #2, both closed with their copies #10 and #20. */
async function twoClosed(ghost: Record<string, unknown> = {}) {
  const ctx = testContext({
    git: fakeGit({
      ghost: { "refs/heads/github-pr/1": "a", "refs/heads/github-pr/2": "b" },
    }),
    github: {
      "GET /repos/acme-gh/app/pulls/1": fork("closed", "a"),
      "GET /repos/acme-gh/app/pulls/2": fork("closed", "b"),
    },
    ghost: {
      ...unused(1, 2),
      "GET /repos/acme/app/pulls/10": copy("closed", "a", "github-pr/1"),
      "GET /repos/acme/app/pulls/20": copy("closed", "b", "github-pr/2"),
      ...ghost,
    },
  });
  for (const n of ["1", "2"])
    await ctx.store.saveLink({
      syncId: ctx.sync.id,
      kind: "pull",
      ghostId: `${n}0`,
      ghostRestId: null,
      githubId: n,
    });
  return ctx;
}
const left = (ctx: Awaited<ReturnType<typeof twoClosed>>) => [
  ...ctx.git.repos.ghost.keys(),
];

test("the original reopened while its copy is still closed keeps the branch", async () => {
  const ctx = await twoClosed();
  ctx.github.routes["GET /repos/acme-gh/app/pulls/1"] = fork("open", "a");
  await deleteClosedForkBranches(ctx);
  expect(left(ctx)).toEqual(["refs/heads/github-pr/1"]);
});

test.each(["head", "base"] as const)(
  "a branch that is the %s of another open pull request is kept",
  async (use) => {
    const ctx = await twoClosed({
      [pulls("acme/app", "acme", "github-pr/1")[use]]: [{ number: 30 }],
    });
    await deleteClosedForkBranches(ctx);
    expect(left(ctx)).toEqual(["refs/heads/github-pr/1"]);
    expect(ctx.store.activity[0]).toMatchObject({
      summary: "Kept github-pr/1 on Ghost",
      error: "Another open pull request uses it",
    });
  },
);

test("a head Ghost Sync pushed is deleted though the fork has moved on", async () => {
  const ctx = await twoClosed();
  ctx.git.repos.ghost.set("refs/heads/github-pr/1", "older");
  await ctx.store.setBase(ctx.sync.id, "refs/heads/github-pr/1", "older");
  await deleteClosedForkBranches(ctx);
  expect(left(ctx)).toEqual([]);
  expect(await ctx.store.listRefs(ctx.sync.id)).toEqual([]);
});

test("one unreadable pull request leaves the rest to be cleaned up, but a rate limit stops the run", async () => {
  const ctx = await twoClosed();
  delete ctx.github.routes["GET /repos/acme-gh/app/pulls/1"];
  await deleteClosedForkBranches(ctx);
  expect(left(ctx)).toEqual(["refs/heads/github-pr/1"]);
  expect(ctx.store.activity.at(-1)?.summary).toBe(
    "Fork branch cleanup finished: 1 deleted",
  );
  ctx.github.routes["GET /repos/acme-gh/app/pulls/1"] = () => {
    throw new RateLimitedError(429, 1000);
  };
  await expect(deleteClosedForkBranches(ctx)).rejects.toBeInstanceOf(
    RateLimitedError,
  );
});
