import { describe, expect, test } from "bun:test";
import { withMarker } from "../format.ts";
import { fakeGit } from "../lib/fake-git.ts";
import { fakeRest, writes } from "../lib/fake-rest.ts";
import { testContext } from "../lib/test-context.ts";
import { RestError } from "../rest.ts";
import { syncPull } from "./pulls.ts";

const feat = "refs/heads/feat";
const main = "refs/heads/main";
const ghostPull = (overrides: Record<string, unknown> = {}) => ({
  number: 3,
  node_id: "PR_g3",
  title: "Add sync",
  body: "Does things",
  state: "open",
  draft: false,
  merged: false,
  user: { login: "bob" },
  labels: [],
  head: { ref: "feat", sha: "h1", repo: { id: 1 } },
  base: { ref: "main", sha: "m1", repo: { id: 1 } },
  html_url: "https://ghost.test/acme/app/pull/3",
  ...overrides,
});
/** GitHub #8, the copy of Ghost #3 as both sides last agreed on it. */
const githubPull = (overrides: Record<string, unknown> = {}) => ({
  number: 8,
  node_id: "PR_gh8",
  title: "Add sync",
  body: withMarker("Does things", "ghost", "bob"),
  state: "open",
  draft: false,
  merged: false,
  user: { login: "ghost-sync[bot]" },
  labels: [],
  head: { ref: "feat", sha: "h1", repo: { id: 2 } },
  base: { ref: "main", sha: "m1", repo: { id: 2 } },
  html_url: "https://github.test/acme-gh/app/pull/8",
  ...overrides,
});
const agreed = {
  title: "Add sync",
  body: "Does things",
  state: "open",
  base: "main",
  draft: false,
  labels: [] as string[],
};
/** Ghost has `feat`; both sides agree on `main`. */
const repos = () => {
  const git = fakeGit({
    ghost: { [feat]: "h1", [main]: "m1" },
    github: { [main]: "m1" },
  });
  return git;
};
/** Linked as Ghost #3 ↔ GitHub #8, with both branches already agreed on both sides. */
const linked = async (
  ctx: ReturnType<typeof testContext>,
  synced: Partial<typeof agreed> = {},
) => {
  ctx.git.repos.github.set(feat, "h1");
  await ctx.store.saveLink({
    syncId: ctx.sync.id,
    kind: "pull",
    ghostId: "3",
    ghostRestId: null,
    githubId: "8",
    synced: { ...agreed, ...synced },
  });
  await ctx.store.setBase(ctx.sync.id, main, "m1");
  await ctx.store.setBase(ctx.sync.id, feat, "h1");
};

describe("syncPull, unlinked", () => {
  test("refs first, then the pull request, attributed, and linked", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull(),
      },
      github: {
        "POST /repos/acme-gh/app/pulls": { number: 8 },
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(ctx.git.pushes).toEqual([
      { side: "github", ref: feat, sha: "h1", expected: null },
    ]);
    expect(writes(ctx.github)).toEqual([
      {
        method: "POST",
        path: "/repos/acme-gh/app/pulls",
        body: {
          title: "Add sync",
          body: withMarker("Does things", "ghost", "bob"),
          head: "feat",
          base: "main",
          draft: false,
        },
      },
      {
        method: "POST",
        path: "/repos/acme-gh/app/issues/8/comments",
        body: {
          body: "<!-- ghost-sync:note -->\nSynced from [Ghost:acme/app#3](https://ghost.test/acme/app/pull/3)",
        },
      },
    ]);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"),
    ).toMatchObject({ githubId: "8" });
  });

  test("a pull request with a twin on the same branches is paired, not copied, and its branches are left alone", async () => {
    const twin = githubPull({
      user: { login: "alice" },
      body: "Ghost twin: #3",
      state: "closed",
      merged: true,
      head: { ref: "feat", sha: "old", repo: { id: 2 } },
    });
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull(),
      },
      github: {
        "GET /repos/acme-gh/app/pulls?state=all&head=acme-gh:feat": [
          githubPull({
            number: 7,
            base: { ref: "dev", sha: "d1", repo: { id: 2 } },
          }),
          githubPull({ number: 9 }),
          twin,
        ],
        "GET /repos/acme-gh/app/pulls/8": twin,
      },
    });
    await syncPull(ctx, "ghost", 3);
    expect(ctx.git.pushes).toEqual([]);
    expect(writes(ctx.github)).toEqual([]);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"),
    ).toMatchObject({ githubId: "8", pairedAt: expect.any(Date) });
    expect(ctx.store.activity.map((a) => a.summary)).toEqual([
      "Paired Ghost pull request #3 with its twin, GitHub pull request #8",
    ]);
  });

  test("the pair agrees on the twin pull request as it is now, and one moved to another base since the list is no twin", async () => {
    const twin = githubPull({ user: { login: "alice" }, body: "stale" });
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull(),
      },
      github: {
        "GET /repos/acme-gh/app/pulls?state=all&head=acme-gh:feat": [twin],
        "GET /repos/acme-gh/app/pulls/8": { ...twin, body: "current" },
      },
    });
    await syncPull(ctx, "ghost", 3);
    expect(
      (await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"))?.synced,
    ).toMatchObject({
      body: { differ: { ghost: "Does things", github: "current" } },
    });

    const moved = testContext({
      git: repos(),
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull(),
      },
      github: {
        "GET /repos/acme-gh/app/pulls?state=all&head=acme-gh:feat": [twin],
        "GET /repos/acme-gh/app/pulls/8": {
          ...twin,
          base: { ref: "dev", sha: "d1", repo: { id: 2 } },
        },
        "POST /repos/acme-gh/app/pulls": { number: 10 },
        "POST /repos/acme-gh/app/issues/10/comments": {},
      },
    });
    await moved.store.setBase(moved.sync.id, main, "m1");
    await syncPull(moved, "ghost", 3);
    expect(
      await moved.store.findLink(moved.sync.id, "pull", "ghost", "3"),
    ).toMatchObject({ githubId: "10", pairedAt: null });
  });

  test("a twin merged before pairing does not close its open twin on a later pass", async () => {
    const merged = githubPull({
      user: { login: "alice" },
      body: "Ghost twin: #3",
      state: "closed",
      merged: true,
    });
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull(),
      },
      github: {
        "GET /repos/acme-gh/app/pulls?state=all&head=acme-gh:feat": [merged],
        "GET /repos/acme-gh/app/pulls/8": merged,
      },
    });
    ctx.git.repos.github.set(feat, "h1");
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await ctx.store.setBase(ctx.sync.id, feat, "h1");
    await syncPull(ctx, "ghost", 3);
    await syncPull(ctx, "github", 8);
    expect(writes(ctx.ghost)).toEqual([]);
    expect(writes(ctx.github)).toEqual([]);
  });

  test("GitHub to Ghost the same way", async () => {
    const ctx = testContext({
      git: fakeGit({
        github: { [feat]: "h1", [main]: "m1" },
        ghost: { [main]: "m1" },
      }),
      github: {
        "POST /repos/acme-gh/app/issues/8/comments": {},
        "GET /repos/acme-gh/app/pulls/8": {
          ...ghostPull({ number: 8, user: { login: "alice" } }),
        },
      },
      ghost: {
        "POST /repos/acme/app/pulls": { number: 3 },
        "POST /repos/acme/app/issues/3/comments": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "github", 8);
    expect(writes(ctx.ghost)[0]).toMatchObject({
      path: "/repos/acme/app/pulls",
      body: {
        head: "feat",
        base: "main",
        body: withMarker("Does things", "github", "alice"),
      },
    });
  });

  test("labels follow once it exists", async () => {
    const bug = { name: "bug", color: "d73a4a", description: null };
    const ctx = testContext({
      git: repos(),
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull({ labels: [bug] }),
      },
      github: {
        "POST /repos/acme-gh/app/pulls": { number: 8 },
        "POST /repos/acme-gh/app/issues/8/comments": {},
        "GET /repos/acme-gh/app/labels/bug": bug,
        "PATCH /repos/acme-gh/app/issues/8": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)[1]).toEqual({
      method: "PATCH",
      path: "/repos/acme-gh/app/issues/8",
      body: { labels: ["bug"] },
    });
  });

  test("a head that could not reach the other side skips the pull request", async () => {
    const git = repos();
    git.rejects.set(`github ${feat}`, "protected");
    const ctx = testContext({
      git,
      ghost: { "GET /repos/acme/app/pulls/3": ghostPull() },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
    expect(
      ctx.store.activity.some((a) => a.kind === "pull" && a.error !== null),
    ).toBe(true);
  });

  test("a host refusal (no commits between) is skipped, not thrown", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          state: "closed",
          merged: true,
        }),
      },
      github: {
        "POST /repos/acme-gh/app/pulls": () => {
          throw new RestError(422, {
            message: "No commits between main and feat",
          });
        },
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(
      ctx.store.activity.some(
        (a) => a.kind === "pull" && a.error?.includes("No commits between"),
      ),
    ).toBe(true);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"),
    ).toBeNull();
  });

  test("a closed pull request is created then closed", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull({ state: "closed" }),
      },
      github: {
        "POST /repos/acme-gh/app/pulls": { number: 8 },
        "POST /repos/acme-gh/app/issues/8/comments": {},
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
        "PATCH /repos/acme-gh/app/pulls/8": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    // Labels and closing come before the note, so a note that fails cannot leave the copy half made.
    expect(writes(ctx.github).at(-2)).toEqual({
      method: "PATCH",
      path: "/repos/acme-gh/app/pulls/8",
      body: expect.objectContaining({ state: "closed" }),
    });
    expect(writes(ctx.github).at(-1)?.path).toBe(
      "/repos/acme-gh/app/issues/8/comments",
    );
  });

  test("written by our bot: left alone", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          user: { login: "ghost-sync[bot]" },
        }),
      },
    });
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
    expect(ctx.git.pushes).toEqual([]);
  });
});

describe("forks", () => {
  test("a Ghost fork's head goes to ghost-pr/<n> on GitHub and heads the copy", async () => {
    const git = repos();
    git.pullHeads.set(3, "fh");
    const ctx = testContext({
      git,
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull({
          head: { ref: "feat", sha: "fh", repo: { id: 99 } },
        }),
      },
      github: {
        "POST /repos/acme-gh/app/pulls": { number: 8 },
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(git.pushes).toContainEqual({
      side: "github",
      ref: "refs/heads/ghost-pr/3",
      sha: "fh",
      expected: null,
    });
    expect(git.pushes.some((p) => p.ref === feat)).toBe(false);
    expect(writes(ctx.github)[0]?.body).toMatchObject({
      head: "ghost-pr/3",
      base: "main",
    });
  });

  test("ghost-pr/<n> follows the fork exactly, force-pushes included", async () => {
    const git = repos();
    git.repos.github.set("refs/heads/ghost-pr/3", "old");
    git.pullHeads.set(3, "rewritten");
    const ctx = testContext({
      git,
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          head: { ref: "feat", sha: "rewritten", repo: { id: 99 } },
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
        "PATCH /repos/acme-gh/app/pulls/8": {},
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(git.pushes).toContainEqual({
      side: "github",
      ref: "refs/heads/ghost-pr/3",
      sha: "rewritten",
      expected: "old",
    });
    expect(ctx.store.activity.map((a) => a.summary)).toContain(
      "Moved ghost-pr/3 to rewritt, the head of Ghost fork pull request #3",
    );
  });

  test("ghost-pr/<n> stays when the pull request closes", async () => {
    const git = repos();
    git.repos.github.set("refs/heads/ghost-pr/3", "fh");
    git.pullHeads.set(3, "fh");
    const ctx = testContext({
      git,
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          state: "closed",
          head: { ref: "feat", sha: "fh", repo: { id: 99 } },
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
        "PATCH /repos/acme-gh/app/pulls/8": {},
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toHaveLength(1);
    expect(git.pushes).toEqual([]);
  });

  const standIn = "refs/heads/github-pr/8";
  /** GitHub #8, opened by Alice from her fork. */
  const forkPull = (overrides: Record<string, unknown> = {}) =>
    ghostPull({
      number: 8,
      user: { login: "alice" },
      head: { ref: "feat", sha: "fh", repo: { id: 77 } },
      ...overrides,
    });
  /** Ghost #3, its copy, headed by the branch that stands for the fork. */
  const copyPull = (overrides: Record<string, unknown> = {}) =>
    ghostPull({
      body: withMarker("Does things", "github", "alice"),
      user: { login: "ghost-sync[bot]" },
      head: { ref: "github-pr/8", sha: "fh", repo: { id: 1 } },
      ...overrides,
    });
  /** Linked as GitHub #8 ↔ Ghost #3. `onGhost` is where github-pr/8 stands; the fork's head is `fh`. */
  const forkLinked = async (
    pulls: { github?: object; ghost?: object },
    onGhost: string | null,
    synced: Partial<typeof agreed> = {},
  ) => {
    const git = repos();
    git.pullHeads.set(8, "fh");
    if (onGhost) git.repos.ghost.set(standIn, onGhost);
    const ctx = testContext({
      git,
      github: {
        "GET /repos/acme-gh/app/pulls/8": forkPull({ ...pulls.github }),
        "PATCH /repos/acme-gh/app/pulls/8": {},
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
      ghost: {
        "GET /repos/acme/app/pulls/3": copyPull({ ...pulls.ghost }),
        "PATCH /repos/acme/app/pulls/3": {},
        "POST /repos/acme/app/issues/3/comments": {},
      },
    });
    await linked(ctx, synced);
    return ctx;
  };
  const closed = { state: "closed" };
  const merged = { state: "closed", merged: true };

  test.each([
    ["its fork", { id: 77 }],
    ["a fork deleted since", null],
  ])(
    "a GitHub pull request from %s is headed on Ghost by github-pr/<n>, at the original commit",
    async (_, repo) => {
      const git = repos();
      git.pullHeads.set(8, "fh");
      const ctx = testContext({
        git,
        github: {
          "GET /repos/acme-gh/app/pulls/8": forkPull({
            head: { ref: "feat", sha: "fh", repo },
          }),
          "POST /repos/acme-gh/app/issues/8/comments": {},
        },
        ghost: {
          "POST /repos/acme/app/pulls": { number: 3 },
          "POST /repos/acme/app/issues/3/comments": {},
        },
      });
      await ctx.store.setBase(ctx.sync.id, main, "m1");
      await syncPull(ctx, "github", 8);
      expect(git.pushes).toEqual([
        { side: "ghost", ref: standIn, sha: "fh", expected: null },
      ]);
      expect(writes(ctx.ghost)[0]?.body).toEqual({
        title: "Add sync",
        body: withMarker("Does things", "github", "alice"),
        head: "github-pr/8",
        base: "main",
        draft: false,
      });
      expect(
        await ctx.store.findLink(ctx.sync.id, "pull", "github", "8"),
      ).toMatchObject({ ghostId: "3" });
    },
  );

  test("a fork pull request closed before it was copied is noted once, not copied", async () => {
    const git = repos();
    git.pullHeads.set(8, "fh");
    const ctx = testContext({
      git,
      github: { "GET /repos/acme-gh/app/pulls/8": forkPull(closed) },
    });
    await syncPull(ctx, "github", 8);
    await syncPull(ctx, "github", 8);
    expect(writes(ctx.ghost)).toEqual([]);
    expect(git.pushes).toEqual([]);
    expect(ctx.store.activity).toHaveLength(1);
    expect(ctx.store.activity.at(-1)).toMatchObject({
      summary:
        "GitHub pull request #8 from a fork closed before it was copied, so it stays on GitHub only",
      error: null,
    });
  });

  test("a person's branch already named github-pr/<n> is left alone and flagged, and the copy follows once it is gone", async () => {
    const git = repos();
    git.repos.ghost.set(standIn, "persons");
    git.pullHeads.set(8, "fh");
    const ctx = testContext({
      git,
      github: {
        "GET /repos/acme-gh/app/pulls/8": forkPull(),
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
      ghost: {
        "POST /repos/acme/app/pulls": { number: 3 },
        "POST /repos/acme/app/issues/3/comments": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "github", 8);
    await syncPull(ctx, "github", 8);
    expect(git.repos.ghost.get(standIn)).toBe("persons");
    expect(writes(ctx.ghost)).toEqual([]);
    expect(
      ctx.store.activity.filter((a) => a.error?.includes("already exists")),
    ).toHaveLength(1);

    git.repos.ghost.delete(standIn);
    await syncPull(ctx, "github", 8);
    expect(git.repos.ghost.get(standIn)).toBe("fh");
    expect(await ctx.store.getRef(ctx.sync.id, standIn)).toMatchObject({
      baseSha: "fh",
      diverged: null,
    });
  });

  test("a branch Ghost Sync pushed before its copy could be made follows a force push", async () => {
    const git = repos();
    git.repos.ghost.set(standIn, "old");
    git.pullHeads.set(8, "fh");
    const ctx = testContext({
      git,
      github: {
        "GET /repos/acme-gh/app/pulls/8": forkPull(),
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
      ghost: {
        "POST /repos/acme/app/pulls": { number: 3 },
        "POST /repos/acme/app/issues/3/comments": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, standIn, "old");
    await syncPull(ctx, "github", 8);
    expect(git.repos.ghost.get(standIn)).toBe("fh");
  });

  test("commits pushed just before the fork closed still reach the branch", async () => {
    const ctx = await forkLinked({ github: closed }, "old");
    await syncPull(ctx, "github", 8);
    expect(ctx.git.repos.ghost.get(standIn)).toBe("fh");
    expect(writes(ctx.ghost).at(-1)?.body).toEqual({ state: "closed" });
  });

  test("a refused head is no longer retried once both halves have closed", async () => {
    const ctx = await forkLinked({ github: closed, ghost: closed }, "old");
    await ctx.store.flagRef(ctx.sync.id, standIn, {
      ghost: "old",
      github: "fh",
      reason: "rejected",
    });
    await syncPull(ctx, "github", 8);
    expect(await ctx.store.getRef(ctx.sync.id, standIn)).toBeNull();
    expect(ctx.git.pushes).toEqual([]);
  });

  test.each(["github", "ghost"] as const)(
    "commits on github-pr/<n> that are not the fork's are replaced, on a pass from %s",
    async (from) => {
      const ctx = await forkLinked({}, "pushed-on-ghost");
      await syncPull(ctx, from, from === "github" ? 8 : 3);
      expect(ctx.git.pushes).toEqual([
        {
          side: "ghost",
          ref: standIn,
          sha: "fh",
          expected: "pushed-on-ghost",
        },
      ]);
    },
  );

  test("statuses reported on the fork's commit before it reached Ghost come with it", async () => {
    const ctx = await forkLinked({}, "old");
    ctx.github.routes["GET /repos/acme-gh/app/commits/fh/statuses"] = [
      {
        context: "ci",
        state: "success",
        description: null,
        target_url: null,
        creator: { login: "ci" },
      },
    ];
    Object.assign(ctx.ghost.routes, {
      "GET /repos/acme/app/commits/fh/status": {},
      "GET /repos/acme/app/commits/fh/statuses": [],
      "POST /repos/acme/app/statuses/fh": {},
    });
    await syncPull(ctx, "github", 8);
    expect(writes(ctx.ghost)).toEqual([
      {
        method: "POST",
        path: "/repos/acme/app/statuses/fh",
        body: { context: "ci", state: "success" },
      },
    ]);
  });

  test.each([
    ["closed on GitHub", { github: closed }, "github"],
    ["closed on Ghost", { ghost: closed }, "ghost"],
    ["merged on GitHub", { github: merged }, "github"],
    ["merged on Ghost", { ghost: merged }, "ghost"],
  ] as const)(
    "%s: the other half closes and the branch stays",
    async (_, pulls, from) => {
      const ctx = await forkLinked(pulls, "fh");
      await syncPull(ctx, from, from === "github" ? 8 : 3);
      const other = from === "github" ? ctx.ghost : ctx.github;
      expect(writes(other).at(-1)).toMatchObject({
        method: "PATCH",
        body: { state: "closed" },
      });
      expect(ctx.git.pushes).toEqual([]);
    },
  );

  test("reopened on GitHub while Ghost refuses the head: the copy stays closed, and a later pass reopens it", async () => {
    const ctx = await forkLinked({ ghost: closed }, "old", closed);
    ctx.git.rejects.set(`ghost ${standIn}`, "protected");
    await syncPull(ctx, "github", 8);
    expect(writes(ctx.ghost)).toEqual([]);
    ctx.git.rejects.clear();
    await syncPull(ctx, "github", 8);
    expect(writes(ctx.ghost)).toEqual([
      {
        method: "PATCH",
        path: "/repos/acme/app/pulls/3",
        body: { state: "open" },
      },
    ]);
  });

  test("reopened on GitHub: the branch is back before the copy reopens", async () => {
    const ctx = await forkLinked({ ghost: closed }, null, closed);
    let headAtReopen: string | undefined;
    ctx.ghost.routes["PATCH /repos/acme/app/pulls/3"] = () => {
      headAtReopen = ctx.git.repos.ghost.get(standIn);
      return {};
    };
    await syncPull(ctx, "github", 8);
    expect(headAtReopen).toBe("fh");
  });
});

describe("syncPull, opened as its author", () => {
  const bobOnGithub = (post: unknown) =>
    fakeRest({ "POST /repos/acme-gh/app/pulls": post });
  /** Bob is Ghost user 5 and linked GitHub; nobody else linked anything. */
  const asBob = (
    ctx: ReturnType<typeof testContext>,
    rest: ReturnType<typeof fakeRest>,
  ) => {
    ctx.authorRest = async (from, authorId, to) =>
      from === "ghost" && authorId === 5 && to === "github" ? rest : null;
  };
  const unlinkedCtx = () =>
    testContext({
      git: repos(),
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull({
          user: { login: "bob", id: 5 },
        }),
      },
      github: {
        "POST /repos/acme-gh/app/pulls": { number: 8 },
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
    });
  const refusing = (status: number, message: string) => () => {
    throw new RestError(status, { message });
  };

  test("an author who linked both sides opens the copy themselves, and the log says so", async () => {
    const ctx = unlinkedCtx();
    const bob = bobOnGithub({ number: 8, user: { login: "bob-gh" } });
    asBob(ctx, bob);
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(writes(bob)).toEqual([
      {
        method: "POST",
        path: "/repos/acme-gh/app/pulls",
        body: {
          title: "Add sync",
          body: withMarker("Does things", "ghost", "bob"),
          head: "feat",
          base: "main",
          draft: false,
        },
      },
    ]);
    // The author opens the copy; the note pointing at the original is the app's.
    expect(writes(ctx.github)).toEqual([
      {
        method: "POST",
        path: "/repos/acme-gh/app/issues/8/comments",
        body: {
          body: "<!-- ghost-sync:note -->\nSynced from [Ghost:acme/app#3](https://ghost.test/acme/app/pull/3)",
        },
      },
    ]);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"),
    ).toMatchObject({ githubId: "8" });
    expect(ctx.store.activity.map((a) => a.summary)).toContain(
      "Copied Ghost pull request #3 as #8, opened by @bob-gh",
    );
  });

  test("an author GitHub refuses (403) gets the copy opened by the app instead", async () => {
    const ctx = unlinkedCtx();
    asBob(
      ctx,
      bobOnGithub(refusing(403, "Resource not accessible by integration")),
    );
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(
      writes(ctx.github).map((call) => `${call.method} ${call.path}`),
    ).toEqual([
      "POST /repos/acme-gh/app/pulls",
      "POST /repos/acme-gh/app/issues/8/comments",
    ]);
    expect(ctx.store.activity.map((a) => a.summary)).toContain(
      "Copied Ghost pull request #3 as #8",
    );
  });

  test("a pull request GitHub refuses outright (422) is not tried again by the app", async () => {
    const ctx = unlinkedCtx();
    asBob(ctx, bobOnGithub(refusing(422, "No commits between main and feat")));
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"),
    ).toBeNull();
  });

  test("a lost answer finds the copy the author opened, which pairing passes over as ours", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull({
          user: { login: "bob", id: 5 },
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls?state=all&head=acme-gh%3Afeat": [
          githubPull({ user: { login: "bob-gh" } }),
        ],
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
    });
    asBob(ctx, bobOnGithub(refusing(504, "Gateway Timeout")));
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([
      {
        method: "POST",
        path: "/repos/acme-gh/app/issues/8/comments",
        body: {
          body: "<!-- ghost-sync:note -->\nSynced from [Ghost:acme/app#3](https://ghost.test/acme/app/pull/3)",
        },
      },
    ]);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"),
    ).toMatchObject({ githubId: "8", pairedAt: null });
  });

  test("a copy opened by its author is recognised by its marker and never copied back", async () => {
    const ctx = testContext({
      git: repos(),
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull({
          user: { login: "bob-gh", id: 9 },
        }),
      },
    });
    await syncPull(ctx, "github", 8);
    expect(writes(ctx.ghost)).toEqual([]);
    expect(ctx.git.pushes).toEqual([]);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "github", "8"),
    ).toBeNull();
  });
});

describe("syncPull, linked", () => {
  test("title, body and state follow", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({ title: "Renamed" }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
        "PATCH /repos/acme-gh/app/pulls/8": {},
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([
      {
        method: "PATCH",
        path: "/repos/acme-gh/app/pulls/8",
        body: { title: "Renamed" },
      },
    ]);
    expect(ctx.store.activity.map((a) => a.summary)).toEqual([
      'Retitled GitHub pull request #8 to "Renamed"',
    ]);
  });

  test("a close is copied with the body attributed, and logged", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          state: "closed",
          body: "Reworded",
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
        "PATCH /repos/acme-gh/app/pulls/8": {},
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([
      {
        method: "PATCH",
        path: "/repos/acme-gh/app/pulls/8",
        body: { body: withMarker("Reworded", "ghost", "bob"), state: "closed" },
      },
    ]);
    expect(ctx.store.activity.map((a) => a.summary)).toEqual([
      "Edited the description of GitHub pull request #8",
      "Closed GitHub pull request #8",
    ]);
  });

  test("a change made only on the copy is left for the copy's own pass", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull(),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull({ state: "closed" }),
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
  });

  test("ready for review and back to draft go through GraphQL", async () => {
    const ready = testContext({
      git: repos(),
      ghost: { "GET /repos/acme/app/pulls/3": ghostPull({ draft: false }) },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull({ draft: true }),
        "PATCH /repos/acme-gh/app/pulls/8": {},
        "GRAPHQL markPullRequestReadyForReview": {},
      },
    });
    await linked(ready, { draft: true });
    await syncPull(ready, "ghost", 3);
    const markCall = ready.github.calls.find((c) => c.method === "GRAPHQL");
    expect(markCall?.path).toBe("markPullRequestReadyForReview");
    expect(JSON.stringify(markCall?.body)).toContain("PR_gh8");

    const draft = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({ draft: true }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
        "PATCH /repos/acme-gh/app/pulls/8": {},
        "GRAPHQL convertPullRequestToDraft": {},
      },
    });
    await linked(draft);
    await syncPull(draft, "ghost", 3);
    expect(draft.github.calls.find((c) => c.method === "GRAPHQL")?.path).toBe(
      "convertPullRequestToDraft",
    );
    expect(draft.store.activity.map((a) => a.summary)).toEqual([
      "Marked GitHub pull request #8 as a draft",
    ]);
  });

  test("merged on Ghost and seen as merged on GitHub: nothing more", async () => {
    const git = repos();
    git.repos.ghost.set(main, "m2");
    git.ancestors.add("m1>m2");
    const ctx = testContext({
      git,
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          state: "closed",
          merged: true,
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull({
          state: "closed",
          merged: true,
        }),
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(git.pushes).toContainEqual({
      side: "github",
      ref: main,
      sha: "m2",
      expected: "m1",
    });
    expect(writes(ctx.github)).toEqual([]);
  });

  test("merged on Ghost, still open on GitHub: commented and closed", async () => {
    const git = repos();
    git.repos.ghost.set(main, "m2");
    git.ancestors.add("m1>m2");
    const ctx = testContext({
      git,
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          state: "closed",
          merged: true,
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
        "POST /repos/acme-gh/app/issues/8/comments": { id: 1 },
        "PATCH /repos/acme-gh/app/pulls/8": {},
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([
      {
        method: "POST",
        path: "/repos/acme-gh/app/issues/8/comments",
        body: { body: "Merged on Ghost" },
      },
      {
        method: "PATCH",
        path: "/repos/acme-gh/app/pulls/8",
        body: expect.objectContaining({ state: "closed" }),
      },
    ]);
  });

  test("merged while the base diverged: the copy stays open", async () => {
    const git = repos();
    git.repos.ghost.set(main, "m2");
    git.repos.github.set(main, "x");
    const ctx = testContext({
      git,
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          state: "closed",
          merged: true,
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull(),
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
    expect(
      (await ctx.store.getRef(ctx.sync.id, main))?.diverged,
    ).not.toBeNull();
  });
});

describe("syncPull edge cases", () => {
  test("a create whose answer was lost finds our copy instead of opening a second", async () => {
    const copy = {
      number: 8,
      title: "Add sync",
      body: withMarker("Does things", "ghost", "bob"),
      user: { login: "ghost-sync[bot]" },
    };
    const ctx = testContext({
      git: repos(),
      ghost: {
        "POST /repos/acme/app/issues/3/comments": {},
        "GET /repos/acme/app/pulls/3": ghostPull(),
      },
      github: {
        "POST /repos/acme-gh/app/pulls": () => {
          throw new RestError(504, { message: "Gateway Timeout" });
        },
        "GET /repos/acme-gh/app/pulls?state=all&head=acme-gh%3Afeat": [copy],
        "POST /repos/acme-gh/app/issues/8/comments": {},
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(
      await ctx.store.findLink(ctx.sync.id, "pull", "ghost", "3"),
    ).toMatchObject({ githubId: "8" });
  });

  test("a retargeted pull request moves its copy's base", async () => {
    const ctx = testContext({
      git: fakeGit({
        ghost: { [feat]: "h1", [main]: "m1", "refs/heads/next": "n1" },
        github: { [main]: "m1", "refs/heads/next": "n1" },
      }),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          base: { ref: "next", sha: "n1", repo: { id: 1 } },
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull({
          base: { ref: "main", sha: "m1", repo: { id: 2 } },
        }),
        "PATCH /repos/acme-gh/app/pulls/8": {},
      },
    });
    await linked(ctx);
    await ctx.store.setBase(ctx.sync.id, "refs/heads/next", "n1");
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)[0]?.body).toMatchObject({ base: "next" });
  });

  test("pull requests that have not changed lately share one fetch in a run", async () => {
    const old = { updated_at: "2020-01-01T00:00:00Z" };
    const ctx = testContext({
      git: repos(),
      ghost: { "GET /repos/acme/app/pulls/3": ghostPull(old) },
      github: { "GET /repos/acme-gh/app/pulls/8": githubPull(old) },
    });
    await linked(ctx);
    let fetches = 0;
    const { fetchBoth } = ctx.git;
    ctx.git.fetchBoth = (...args) => {
      fetches++;
      return fetchBoth(...args);
    };
    await syncPull(ctx, "ghost", 3);
    await syncPull(ctx, "github", 8);
    expect(fetches).toBe(1);
  });

  test("a merge is not acted on with a base last seen before it moved", async () => {
    const old = { updated_at: "2020-01-01T00:00:00Z" };
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          ...old,
          state: "closed",
          merged: true,
        }),
        "GET /repos/acme/app/pulls?state=open&head=acme:main": [],
      },
      github: { "GET /repos/acme-gh/app/pulls/8": githubPull(old) },
    });
    await linked(ctx);
    ctx.fetched = {
      at: Date.now() - 1000,
      refs: await ctx.git.fetchBoth("", await ctx.remote()),
    };
    ctx.git.repos.ghost.set(main, "ours");
    ctx.git.repos.github.set(main, "theirs");
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
    expect(
      (await ctx.store.getRef(ctx.sync.id, main))?.diverged,
    ).not.toBeNull();
  });

  test("labels changed on a linked pull request follow", async () => {
    const bug = { name: "bug", color: "d73a4a", description: null };
    const ctx = testContext({
      git: repos(),
      ghost: { "GET /repos/acme/app/pulls/3": ghostPull({ labels: [bug] }) },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull({ labels: [] }),
        "PATCH /repos/acme-gh/app/pulls/8": {},
        "GET /repos/acme-gh/app/labels/bug": bug,
        "PATCH /repos/acme-gh/app/issues/8": {},
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github).at(-1)).toEqual({
      method: "PATCH",
      path: "/repos/acme-gh/app/issues/8",
      body: { labels: ["bug"] },
    });
    expect(ctx.store.activity.map((a) => a.summary)).toEqual([
      "Set the labels of GitHub pull request #8 to bug",
    ]);
  });

  test("merged on one side, closed without merging on the other: left as is", async () => {
    const ctx = testContext({
      git: repos(),
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          state: "closed",
          merged: true,
        }),
      },
      github: {
        "GET /repos/acme-gh/app/pulls/8": githubPull({ state: "closed" }),
      },
    });
    await linked(ctx);
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
  });

  test("a fork head GitHub refuses leaves the pull request uncopied, with the reason logged", async () => {
    const git = repos();
    git.pullHeads.set(3, "fh");
    git.rejects.set("github refs/heads/ghost-pr/3", "protected");
    const ctx = testContext({
      git,
      ghost: {
        "GET /repos/acme/app/pulls/3": ghostPull({
          head: { ref: "feat", sha: "fh", repo: { id: 99 } },
        }),
      },
    });
    await ctx.store.setBase(ctx.sync.id, main, "m1");
    await syncPull(ctx, "ghost", 3);
    expect(writes(ctx.github)).toEqual([]);
    expect(
      ctx.store.activity.some(
        (a) => a.kind === "pull" && a.error?.includes("protected"),
      ),
    ).toBe(true);
  });

  test("a vanished source is skipped and logged", async () => {
    const ctx = testContext({ git: repos() });
    await syncPull(ctx, "ghost", 3);
    expect(ctx.store.activity).toEqual([
      expect.objectContaining({
        kind: "pull",
        error: expect.stringContaining("404"),
      }),
    ]);
  });
});
