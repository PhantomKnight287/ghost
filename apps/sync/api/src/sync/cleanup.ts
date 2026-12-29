import { RateLimitedError, RestError } from "../rest.ts";
import { other, SIDE_NAME, type Side } from "../side.ts";
import { repoPath, type SyncContext } from "./context.ts";
import { isFork, type Pull } from "./pulls.ts";
import { FORK_BRANCH } from "./refs.ts";
import { done, skipped } from "./write.ts";

type Half = Pick<Pull, "state" | "head" | "base">;

/** Deletes each branch that stands for a fork's pull request once both halves have closed. One that holds commits someone else pushed is kept, since nothing else may hold them; the fork's own stay readable through the original pull request, and reopening that brings the branch back. */
export async function deleteClosedForkBranches(ctx: SyncContext) {
  const remotes = await ctx.remote();
  const refs = await ctx.git.fetchBoth(ctx.dir, remotes);
  let deleted = 0;
  for (const side of ["ghost", "github"] as const) {
    const to = other(side);
    for (const [ref, sha] of refs[to]) {
      const [, fork, number] = FORK_BRANCH.exec(ref) ?? [];
      if (fork !== side || !number) continue;
      const branch = ref.slice("refs/heads/".length);
      let kept: string | null;
      try {
        const verdict = await judge(ctx, side, number, branch, sha);
        if (verdict === "not ours or in use") continue;
        kept = verdict === "delete" ? null : verdict.keep;
        if (!kept) {
          const pushed = await ctx.git.pushRef(
            ctx.dir,
            remotes[to],
            ref,
            null,
            sha,
          );
          if (!pushed.ok) kept = `${pushed.reason}: ${pushed.message}`;
        }
      } catch (error) {
        // One unreadable pull request must not keep the rest from being cleaned up; a rate limit or a refused token is not its own.
        if (
          error instanceof RateLimitedError ||
          (error instanceof RestError && error.status === 401)
        )
          throw error;
        kept = error instanceof Error ? error.message : String(error);
      }
      if (kept) {
        await skipped(
          ctx,
          to,
          "refs",
          `Kept ${branch} on ${SIDE_NAME[to]}`,
          kept,
        );
        continue;
      }
      await ctx.store.setBase(ctx.sync.id, ref, null);
      deleted++;
      await done(
        ctx,
        to,
        "refs",
        `Deleted ${branch} at ${sha.slice(0, 7)}, as ${SIDE_NAME[side]} pull request #${number} is closed`,
      );
    }
  }
  await ctx.store.addActivity({
    syncId: ctx.sync.id,
    direction: null,
    kind: "sync",
    summary: `Fork branch cleanup finished: ${deleted} deleted`,
    error: null,
  });
}

/** Whether `branch` still serves the fork pull request it stands for, or something else needs it. */
async function judge(
  ctx: SyncContext,
  side: Side,
  number: string,
  branch: string,
  sha: string,
): Promise<"delete" | "not ours or in use" | { keep: string }> {
  const to = other(side);
  const link = await ctx.store.findLink(ctx.sync.id, "pull", side, number);
  if (!link) return "not ours or in use";
  const half = (on: Side) =>
    ctx.rest[on].request<Half>(
      "GET",
      `${repoPath(ctx, on)}/pulls/${on === "ghost" ? link.ghostId : link.githubId}`,
    );
  const original = await half(side);
  const row = await ctx.store.getRef(ctx.sync.id, `refs/heads/${branch}`);
  // Hosts close every open pull request into or from a branch that goes.
  let used = false;
  for (const filter of [
    `head=${encodeURIComponent(`${ctx.repo[to].owner}:${branch}`)}`,
    `base=${encodeURIComponent(branch)}`,
  ])
    for await (const _ of ctx.rest[to].paginate(
      `${repoPath(ctx, to)}/pulls?state=open&${filter}`,
    ))
      used = true;
  // Read last, so little time is left for it to be reopened before the branch goes.
  const copy = await half(to);
  if (
    !isFork(original) ||
    copy.head.ref !== branch ||
    original.state === "open" ||
    copy.state === "open"
  )
    return "not ours or in use";
  if (used) return { keep: "Another open pull request uses it" };
  if (original.head.sha !== sha && row?.baseSha !== sha)
    return { keep: "It holds commits that are not the fork's" };
  return "delete";
}
