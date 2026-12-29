import { other, SIDE_NAME } from "../side.ts";
import { repoPath, type SyncContext } from "./context.ts";
import { isFork, type Pull } from "./pulls.ts";
import { FORK_BRANCH } from "./refs.ts";
import { done, skipped } from "./write.ts";

type Half = Pick<Pull, "state" | "head" | "base">;

/** Deletes each branch that stands for a fork's pull request once both halves have closed. One that holds other commits than the fork's is kept, since nothing else may hold them; the fork's own stay readable through the original pull request, and reopening that brings the branch back. */
export async function deleteClosedForkBranches(ctx: SyncContext) {
  const remotes = await ctx.remote();
  const refs = await ctx.git.fetchBoth(ctx.dir, remotes);
  let deleted = 0;
  for (const side of ["ghost", "github"] as const) {
    const to = other(side);
    for (const [ref, sha] of refs[to]) {
      const [, fork, number] = FORK_BRANCH.exec(ref) ?? [];
      if (fork !== side || !number) continue;
      const link = await ctx.store.findLink(ctx.sync.id, "pull", side, number);
      if (!link) continue;
      const branch = ref.slice("refs/heads/".length);
      const kept = (why: unknown) =>
        skipped(ctx, to, "refs", `Kept ${branch} on ${SIDE_NAME[to]}`, why);
      const half = (on: typeof side) =>
        ctx.rest[on].request<Half>(
          "GET",
          `${repoPath(ctx, on)}/pulls/${on === "ghost" ? link.ghostId : link.githubId}`,
        );
      const [original, copy] = [await half(side), await half(to)];
      // Any other branch by this name is a person's.
      if (!isFork(original) || copy.head.ref !== branch) continue;
      if (original.state === "open" || copy.state === "open") continue;
      if (original.head.sha !== sha) {
        await kept("It holds commits that are not the fork's");
        continue;
      }
      const pushed = await ctx.git.pushRef(
        ctx.dir,
        remotes[to],
        ref,
        null,
        sha,
      );
      if (!pushed.ok) {
        await kept(`${pushed.reason}: ${pushed.message}`);
        continue;
      }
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
