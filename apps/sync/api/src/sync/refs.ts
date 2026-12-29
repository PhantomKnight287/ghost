import type { Remote } from "../git.ts";
import { RateLimitedError } from "../rest.ts";
import { other, type Side } from "../side.ts";
import type { RefFlag } from "../store.ts";
import { repoPath, type SyncContext } from "./context.ts";
import { isHistory } from "./history.ts";
import { syncStatuses } from "./statuses.ts";

export type RefState = {
  base: string | null;
  ghost: string | null;
  github: string | null;
  ghostHasGithub: boolean;
  githubHasGhost: boolean;
};
export type RefAction =
  | { kind: "none" }
  | { kind: "record"; sha: string | null }
  | { kind: "copy"; to: Side; sha: string | null; expected: string | null }
  | { kind: "diverged" };

/** The three-way comparison against the last synced base. A copy only ever replaces a target that still equals the base, or fast-forwards it. */
export function decideRef({
  base,
  ghost,
  github,
  ghostHasGithub,
  githubHasGhost,
}: RefState): RefAction {
  if (ghost === github)
    return ghost === base ? { kind: "none" } : { kind: "record", sha: ghost };
  if (ghost === base)
    return { kind: "copy", to: "ghost", sha: github, expected: ghost };
  if (github === base)
    return { kind: "copy", to: "github", sha: ghost, expected: github };
  if (ghost !== null && github !== null) {
    if (githubHasGhost)
      return { kind: "copy", to: "ghost", sha: github, expected: ghost };
    if (ghostHasGithub)
      return { kind: "copy", to: "github", sha: ghost, expected: github };
  }
  return { kind: "diverged" };
}

const short = (sha: string | null) => sha?.slice(0, 7) ?? "deleted";

/** The branch that stands on the other side for the head of `side`'s fork pull request `number`, since a host cannot see the other's forks. */
export const forkBranch = (side: Side, number: number) =>
  `${side}-pr/${number}`;
/** Any branch under a kept name: the side whose fork it stands for, and the pull request's number unless a person named it. */
export const FORK_BRANCH = /^refs\/heads\/(ghost|github)-pr\/(\d+$)?/;
/** How long before a fetch an item must have last changed for that fetch to have seen its commits, allowing for clocks that differ. */
const CLOCK_MARGIN_MS = 60_000;

async function fetchRefs(ctx: SyncContext, remotes: Record<Side, Remote>) {
  const at = Date.now();
  const refs = await ctx.git.fetchBoth(ctx.dir, remotes);
  ctx.fetched = { at, refs };
  return refs;
}

/** Brings every branch and tag (or only `only`) into agreement. `ghost-pr/*` and `github-pr/*` heads belong to pull requests. `changedAt`, when the item asking last changed, lets a run over many items reuse a fetch made since; a stale one only costs a refused push, as every push names the commit it replaces. Returns each side's refs as last fetched. */
export async function syncRefs(
  ctx: SyncContext,
  only?: string[],
  changedAt?: string,
) {
  const remotes = await ctx.remote();
  let fetched =
    ctx.fetched &&
    changedAt &&
    Date.parse(changedAt) < ctx.fetched.at - CLOCK_MARGIN_MS
      ? ctx.fetched.refs
      : await fetchRefs(ctx, remotes);
  const stored = await ctx.store.listRefs(ctx.sync.id);
  const names = new Set([
    ...fetched.ghost.keys(),
    ...fetched.github.keys(),
    ...stored.map((r) => r.name),
  ]);

  const setup = ctx.sync.refsAtSetup;
  for (const name of names) {
    if (only && !only.includes(name)) continue;
    // Without backfill, a ref no one has moved since the sync started is history; a webhook naming it still syncs it.
    if (
      !only &&
      setup &&
      !stored.some((r) => r.name === name) &&
      fetched.ghost.get(name) === setup.ghost[name] &&
      fetched.github.get(name) === setup.github[name]
    )
      continue;
    const reserved = FORK_BRANCH.exec(name);
    if (reserved) {
      const [, fork, number] = reserved;
      const side = fork as Side;
      const row = stored.find((r) => r.name === name);
      // A stand-in has a number, is never on its fork's own side, and was pushed by Ghost Sync; any other branch here is a person's.
      if (
        !number ||
        fetched[side].has(name) ||
        (!row && !(await ctx.store.findLink(ctx.sync.id, "pull", side, number)))
      )
        await noteReserved(ctx, name);
      else if (!only && row?.diverged)
        await ctx.store.enqueueJob(ctx.sync.id, {
          kind: "pull",
          from: side,
          number: Number(number),
        });
      continue;
    }
    for (let attempt = 1; ; attempt++) {
      const outcome = await syncRef(ctx, remotes, name, fetched);
      // A lease failure means a person pushed between our fetch and our push: compare again once against what they pushed.
      if (outcome !== "lease" || attempt === 2) break;
      fetched = await fetchRefs(ctx, remotes);
    }
  }
  return fetched;
}

/** Says once that a person's branch is not synced for its name. */
async function noteReserved(ctx: SyncContext, name: string) {
  const summary = `${name.slice("refs/heads/".length)} is not synced: names under ghost-pr/ and github-pr/ are kept for pull requests from forks`;
  if (await ctx.store.hasActivity(ctx.sync.id, summary)) return;
  await ctx.store.addActivity({
    syncId: ctx.sync.id,
    direction: null,
    kind: "refs",
    summary,
    error: null,
  });
}

/** Queues every open pull request `branch` was holding up while its sides differed: one not copied yet, or one whose other half already closed. Nothing else would bring them back until someone touched them. */
async function requeueWaiting(ctx: SyncContext, branch: string) {
  const open = { ghost: new Set<string>(), github: new Set<string>() };
  for (const side of ["ghost", "github"] as const)
    for (const filter of [
      `base=${encodeURIComponent(branch)}`,
      `head=${encodeURIComponent(`${ctx.repo[side].owner}:${branch}`)}`,
    ])
      for await (const pull of ctx.rest[side].paginate<{
        number: number;
        updated_at?: string;
      }>(`${repoPath(ctx, side)}/pulls?state=open&${filter}`))
        if (!isHistory(ctx, null, pull.updated_at))
          open[side].add(String(pull.number));
  for (const side of ["ghost", "github"] as const) {
    const to = other(side);
    for (const number of open[side]) {
      const link = await ctx.store.findLink(ctx.sync.id, "pull", side, number);
      const half = link && (to === "ghost" ? link.ghostId : link.githubId);
      if (half && open[to].has(half)) continue;
      await ctx.store.enqueueJob(
        ctx.sync.id,
        half
          ? { kind: "pull", from: to, number: Number(half) }
          : { kind: "pull", from: side, number: Number(number) },
      );
    }
  }
}

async function syncRef(
  ctx: SyncContext,
  remotes: Record<Side, Remote>,
  name: string,
  fetched: Record<Side, Map<string, string>>,
) {
  const ghost = fetched.ghost.get(name) ?? null;
  const github = fetched.github.get(name) ?? null;
  const row = await ctx.store.getRef(ctx.sync.id, name);
  // A ref both sides agreed on when a sync started without backfill has that commit as its base until one is recorded.
  const setup = ctx.sync.refsAtSetup;
  const setupBase =
    setup && setup.ghost[name] === setup.github[name]
      ? (setup.ghost[name] ?? null)
      : null;
  const both = ghost !== null && github !== null && ghost !== github;
  const action = decideRef({
    base: row?.baseSha ?? setupBase,
    ghost,
    github,
    ghostHasGithub: both && (await ctx.git.isAncestor(ctx.dir, github, ghost)),
    githubHasGhost: both && (await ctx.git.isAncestor(ctx.dir, ghost, github)),
  });

  // A ref still where both sides had it at setup agrees, but only a recorded base tells pull requests so.
  if (
    action.kind === "none" &&
    !row?.diverged &&
    (row?.baseSha || ghost === null)
  )
    return "done";
  // Queued before the flag is cleared, so a failure here leaves the flag for the next pass to try again, and must not stop the remaining refs from syncing.
  const settle = async (sha: string | null) => {
    if (row?.diverged && name.startsWith("refs/heads/")) {
      const branch = name.slice("refs/heads/".length);
      try {
        await requeueWaiting(ctx, branch);
      } catch (error) {
        if (error instanceof RateLimitedError) throw error;
        await ctx.store.addActivity({
          syncId: ctx.sync.id,
          direction: null,
          kind: "refs",
          summary: `Could not list the pull requests waiting for ${branch}`,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }
    await ctx.store.setBase(ctx.sync.id, name, sha);
    await forgetSetup(ctx, name);
  };
  if (action.kind === "record" || action.kind === "none") {
    await settle(action.kind === "record" ? action.sha : ghost);
    return "done";
  }
  if (action.kind === "diverged") {
    await flag(ctx, name, row?.diverged ?? null, {
      ghost,
      github,
      reason: "diverged",
    });
    return "done";
  }

  const pushed = await ctx.git.pushRef(
    ctx.dir,
    remotes[action.to],
    name,
    action.sha,
    action.expected,
  );
  if (pushed.ok) {
    if (action.sha === null) fetched[action.to].delete(name);
    else fetched[action.to].set(name, action.sha);
    await settle(action.sha);
    const verb =
      action.sha === null
        ? "Deleted"
        : action.expected === null
          ? "Created"
          : "Moved";
    const summary = `${verb} ${name.replace(/^refs\/(heads|tags)\//, "")}${action.sha === null ? "" : ` at ${short(action.sha)}`}`;
    await ctx.store.addActivity({
      syncId: ctx.sync.id,
      direction: action.to,
      kind: "refs",
      summary,
      error: null,
    });
    // Statuses reported before the commit arrived were skipped then; the commit is here now.
    if (action.sha !== null)
      await syncStatuses(ctx, other(action.to), action.sha);
    return "done";
  }
  if (pushed.reason === "lease") return "lease";
  // The setup base stays until a push lands, so a retry after the host lifts its rule still knows which side moved.
  await flag(ctx, name, row?.diverged ?? null, {
    ghost,
    github,
    reason: `rejected: ${pushed.message}`,
  });
  return "done";
}

/** Once a ref has synced, where it stood at setup says nothing more: a deletion synced since removes its base, and the setup commit must not come back as one. */
async function forgetSetup(ctx: SyncContext, name: string) {
  const setup = ctx.sync.refsAtSetup;
  if (!setup || (!(name in setup.ghost) && !(name in setup.github))) return;
  const { [name]: _ghost, ...ghost } = setup.ghost;
  const { [name]: _github, ...github } = setup.github;
  ctx.sync.refsAtSetup = { ghost, github };
  await ctx.store.updateSync(ctx.sync.id, {
    refsAtSetup: ctx.sync.refsAtSetup,
  });
}

/** Records the flag and tells people once per distinct state; a notice that failed is retried until it lands. */
async function flag(
  ctx: SyncContext,
  name: string,
  current: RefFlag | null,
  next: RefFlag,
) {
  const same =
    current !== null &&
    current.ghost === next.ghost &&
    current.github === next.github &&
    current.reason === next.reason;
  if (same && current.notified !== false) return;
  let state: RefFlag = same
    ? current
    : { ...next, notified: false, posted: [] };
  if (!same) {
    await ctx.store.flagRef(ctx.sync.id, name, state);
    const summary = `${name} not synced (${next.reason}): Ghost at ${short(next.ghost)}, GitHub at ${short(next.github)}`;
    await ctx.store.addActivity({
      syncId: ctx.sync.id,
      direction: null,
      kind: "refs",
      summary,
      error: next.reason,
    });
  }
  // Each comment is recorded as it lands, so a retry after a partial failure posts only the ones still missing.
  const posted = async (target: string) => {
    state = { ...state, posted: [...(state.posted ?? []), target] };
    await ctx.store.flagRef(ctx.sync.id, name, state);
  };
  try {
    if (name.startsWith("refs/heads/"))
      await notifyPulls(ctx, name.slice("refs/heads/".length), state, posted);
    await ctx.store.flagRef(ctx.sync.id, name, { ...state, notified: true });
  } catch (error) {
    // The flag is saved either way; a failed notice must not stop the remaining refs from syncing.
    const message = error instanceof Error ? error.message : String(error);
    await ctx.store.addActivity({
      syncId: ctx.sync.id,
      direction: null,
      kind: "comment",
      summary: `Could not comment on pull requests from ${name}`,
      error: message,
    });
  }
}

/** Comments on both halves of every linked pull request headed by `branch`, skipping targets in `state.posted`. */
async function notifyPulls(
  ctx: SyncContext,
  branch: string,
  state: RefFlag,
  posted: (target: string) => Promise<void>,
) {
  const body = `Ghost Sync stopped syncing \`${branch}\`: Ghost is at ${short(state.ghost)} and GitHub at ${short(state.github)} (${state.reason}). Make the two sides agree, for example by merging one into the other, and syncing resumes.`;
  const { owner } = ctx.repo.ghost;
  // Linked pull requests exist on both sides, so Ghost's list finds every pair.
  const pulls = await ctx.rest.ghost.request<{ number: number }[]>(
    "GET",
    `/repos/${owner}/${ctx.repo.ghost.name}/pulls?state=open&head=${owner}:${branch}`,
  );
  for (const pull of pulls) {
    const link = await ctx.store.findLink(
      ctx.sync.id,
      "pull",
      "ghost",
      String(pull.number),
    );
    if (!link) continue;
    for (const [side, number] of [
      ["ghost", link.ghostId],
      ["github", link.githubId],
    ] as const) {
      const target = `${side}#${number}`;
      if (state.posted?.includes(target)) continue;
      const repo = ctx.repo[side];
      await ctx.rest[side].request(
        "POST",
        `/repos/${repo.owner}/${repo.name}/issues/${number}/comments`,
        { body },
      );
      await posted(target);
    }
  }
}
