import { mergedText, readMarker } from "../format.ts";
import { RestError } from "../rest.ts";
import { other, SIDE_NAME, type Side } from "../side.ts";
import { repoPath, type SyncContext } from "./context.ts";
import { copiedBody, ensureLabel, type Label, noteLink } from "./issues.ts";
import {
  describeChanges,
  isNewer,
  keptApartSince,
  mergeFields,
  pairedFields,
} from "./fields.ts";
import { forkBranch, syncRefs } from "./refs.ts";
import { syncStatuses } from "./statuses.ts";
import { createOnce, done, isNotFound, skipped } from "./write.ts";

type Branch = {
  ref: string;
  sha: string;
  repo: { id: number | string } | null;
};
type Pull = {
  number: number;
  node_id: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  user: { login: string; id?: number };
  labels?: Label[];
  head: Branch;
  base: Branch;
  updated_at?: string;
  html_url: string;
};

/** The fields a pull request's copy follows; the head is the branch itself and moves with it. */
const pullFields = (pull: Pull) => ({
  title: pull.title,
  body: readMarker(pull.body ?? "").body,
  state: pull.state,
  base: pull.base.ref,
  draft: pull.draft,
  labels: (pull.labels ?? []).map((l) => l.name).sort(),
});

/** Ghost Sync opened it: as the app, or as the person who wrote the original, in which case only the marker tells. */
const writtenBySync = (ctx: SyncContext, side: Side, pull: Pull) =>
  pull.user.login === ctx.bot[side] ||
  readMarker(pull.body ?? "").from !== null;

const isFork = (pull: Pull) =>
  pull.head.repo === null || pull.head.repo.id !== pull.base.repo?.id;

/** Both sides hold the same commit for `ref` and it is not flagged. */
async function agreed(ctx: SyncContext, ref: string) {
  const row = await ctx.store.getRef(ctx.sync.id, ref);
  return Boolean(row?.baseSha) && !row?.diverged;
}

/** Keeps the branch that stands for fork pull request `number` of `side` on the other side exactly at the fork's head while `open`, and removes it otherwise. `refs` is where the other side's refs were last seen. Returns whether the other side now holds the head. */
async function syncForkHead(
  ctx: SyncContext,
  side: Side,
  number: number,
  open: boolean,
  refs: Map<string, string>,
) {
  const to = other(side);
  const branch = forkBranch(side, number);
  const ref = `refs/heads/${branch}`;
  const remotes = await ctx.remote();
  const current = refs.get(ref) ?? null;
  const wanted = open
    ? await ctx.git.fetchPullHead(ctx.dir, remotes[side], number)
    : null;
  if (wanted === current) return open;
  const pushed = await ctx.git.pushRef(
    ctx.dir,
    remotes[to],
    ref,
    wanted,
    current,
  );
  if (!pushed.ok) {
    await skipped(
      ctx,
      to,
      "pull",
      `Could not update ${branch} for ${SIDE_NAME[side]} pull request #${number}`,
      `${pushed.reason}: ${pushed.message}`,
    );
    return false;
  }
  await done(
    ctx,
    to,
    "refs",
    wanted === null
      ? `Deleted ${branch}, as ${SIDE_NAME[side]} pull request #${number} closed`
      : `Moved ${branch} to ${wanted.slice(0, 7)}, the head of ${SIDE_NAME[side]} fork pull request #${number}`,
  );
  // Statuses reported before the commit arrived were skipped then; the commit is here now.
  if (wanted !== null) await syncStatuses(ctx, side, wanted);
  return open;
}

/** Brings pull request `number` on `from` into agreement on the other side: branches first, then the pull request itself. */
export async function syncPull(ctx: SyncContext, from: Side, number: number) {
  const to = other(from);
  let source: Pull;
  try {
    source = await ctx.rest[from].request<Pull>(
      "GET",
      `${repoPath(ctx, from)}/pulls/${number}`,
    );
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await skipped(
      ctx,
      to,
      "pull",
      `${SIDE_NAME[from]} pull request #${number} is gone`,
      error,
    );
    return;
  }

  const link = await ctx.store.findLink(
    ctx.sync.id,
    "pull",
    from,
    String(number),
  );
  if (!link && writtenBySync(ctx, from, source)) return;
  const fork = isFork(source);

  if (!link && !fork) {
    const twin = await findTwinPull(ctx, to, source);
    if (twin) {
      const ids =
        from === "ghost"
          ? { ghostId: String(number), githubId: String(twin.number) }
          : { ghostId: String(twin.number), githubId: String(number) };
      await ctx.store.saveLink({
        syncId: ctx.sync.id,
        kind: "pull",
        ghostRestId: null,
        ...ids,
        synced: pairedFields(
          from === "ghost"
            ? { ghost: pullFields(source), github: pullFields(twin) }
            : { ghost: pullFields(twin), github: pullFields(source) },
        ),
        pairedAt: new Date(),
      });
      await done(
        ctx,
        to,
        "pull",
        `Paired ${SIDE_NAME[from]} pull request #${number} with its twin, ${SIDE_NAME[to]} pull request #${twin.number}`,
      );
      return;
    }
  }

  const head = `refs/heads/${source.head.ref}`;
  const base = `refs/heads/${source.base.ref}`;
  const refs = await syncRefs(ctx, fork ? [base] : [head, base]);

  if (!link) {
    const headOnTarget = fork
      ? await syncForkHead(ctx, from, number, source.state === "open", refs[to])
      : await agreed(ctx, head);
    if (fork && source.state === "closed") {
      await ctx.store.addActivity({
        syncId: ctx.sync.id,
        direction: to,
        kind: "pull",
        summary: `${SIDE_NAME[from]} pull request #${number} from a fork closed before it was copied, so it stays on ${SIDE_NAME[from]} only`,
        error: null,
      });
      return;
    }
    const targetHead = fork ? forkBranch(from, number) : source.head.ref;
    if (!headOnTarget || !(await agreed(ctx, base))) {
      await skipped(
        ctx,
        to,
        "pull",
        `${SIDE_NAME[from]} pull request #${number} waits for ${targetHead} and ${source.base.ref} to agree on both sides`,
        "branches not synced",
      );
      return;
    }
    await createPull(ctx, from, source, targetHead);
    return;
  }

  const counterpart = Number(to === "ghost" ? link.ghostId : link.githubId);
  const target = await ctx.rest[to].request<Pull>(
    "GET",
    `${repoPath(ctx, to)}/pulls/${counterpart}`,
  );
  // Either half may be the fork's: our own writes bring no event back, so a pass from the copy has to keep the fork's branch right too.
  const followFork = async (open: boolean) => {
    if (fork) await syncForkHead(ctx, from, number, open, refs[to]);
    else if (isFork(target))
      await syncForkHead(ctx, to, counterpart, open, refs[from]);
  };

  // A merge reaches the other side through its branches; the copy only needs closing when the host did not see the merge itself.
  if (source.merged) {
    // A twin merged before pairing was agreed to differ from its open twin; only a merge since then is news.
    if (keptApartSince(link.synced, "state", from, "closed")) return;
    if (target.merged || target.state === "closed") {
      await followFork(false);
      return;
    }
    if (!(await agreed(ctx, base))) return;
    await ctx.rest[to].request(
      "POST",
      `${repoPath(ctx, to)}/issues/${counterpart}/comments`,
      { body: mergedText(from) },
    );
    await ctx.rest[to].request(
      "PATCH",
      `${repoPath(ctx, to)}/pulls/${counterpart}`,
      { state: "closed" },
    );
    await done(
      ctx,
      to,
      "pull",
      `Closed #${counterpart}: ${SIDE_NAME[from]} pull request #${number} was merged`,
    );
    await followFork(false);
    return;
  }

  const { write, agreed: synced } = mergeFields(
    from,
    pullFields(source),
    pullFields(target),
    link.synced,
    isNewer(source, target),
  );
  // Hosts refuse to reopen a pull request with no head branch and close an open one whose branch goes, so the branch comes before the state and goes after it.
  const open = (write.state ?? target.state) === "open";
  if (open) await followFork(true);
  const { draft, labels, ...rest } = write;
  if (Object.keys(rest).length > 0) {
    await ctx.rest[to].request(
      "PATCH",
      `${repoPath(ctx, to)}/pulls/${counterpart}`,
      "body" in rest
        ? {
            ...rest,
            body: copiedBody(ctx, from, source.user.login, source.body),
          }
        : rest,
    );
  }
  if (draft !== undefined) {
    const mutation = draft
      ? "convertPullRequestToDraft"
      : "markPullRequestReadyForReview";
    await ctx.rest[to].graphql(
      `mutation($id: ID!) { ${mutation}(input: { pullRequestId: $id }) { clientMutationId } }`,
      { id: target.node_id },
    );
  }
  if (labels !== undefined)
    await setLabels(ctx, to, counterpart, source.labels ?? []);
  for (const summary of describeChanges(
    write,
    `${SIDE_NAME[to]} pull request #${counterpart}`,
  ))
    await done(ctx, to, "pull", summary);
  await ctx.store.saveLink({ ...link, synced });
  if (!open) await followFork(false);
}

/**
 * The pull request on `side` a person opened by hand from the same branches as `source`, as people did before Ghost Sync: the only unlinked one Ghost Sync did not write, or, among several, the only one with the same title. None found means the pull request is copied instead.
 */
async function findTwinPull(ctx: SyncContext, side: Side, source: Pull) {
  const listed: Pull[] = [];
  try {
    for await (const pull of ctx.rest[side].paginate<Pull>(
      `${repoPath(ctx, side)}/pulls?state=all&head=${encodeURIComponent(`${ctx.repo[side].owner}:${source.head.ref}`)}`,
    ))
      listed.push(pull);
  } catch (error) {
    // A repository that cannot be listed has no twins to find; the create that follows reports the real problem.
    if (!isNotFound(error)) throw error;
    return undefined;
  }
  const candidates = [];
  for (const pull of listed) {
    if (writtenBySync(ctx, side, pull) || pull.base.ref !== source.base.ref)
      continue;
    if (
      !(await ctx.store.findLink(
        ctx.sync.id,
        "pull",
        side,
        String(pull.number),
      ))
    )
      candidates.push(pull);
  }
  const titled =
    candidates.length > 1
      ? candidates.filter((pull) => pull.title === source.title)
      : candidates;
  const [found] = titled;
  if (titled.length !== 1 || !found) return undefined;
  // The pair's agreed state must be the twin as it is now, and it must still be a twin.
  let current: Pull;
  try {
    current = await ctx.rest[side].request<Pull>(
      "GET",
      `${repoPath(ctx, side)}/pulls/${found.number}`,
    );
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return undefined;
  }
  const stillTwin =
    !writtenBySync(ctx, side, current) &&
    current.head.ref === source.head.ref &&
    current.base.ref === source.base.ref &&
    (candidates.length === 1 || current.title === source.title);
  return stillTwin ? current : undefined;
}

async function createPull(
  ctx: SyncContext,
  from: Side,
  source: Pull,
  head: string,
) {
  const to = other(from);
  const fields = {
    title: source.title,
    body: copiedBody(ctx, from, source.user.login, source.body),
    head,
    base: source.base.ref,
    draft: source.draft,
  };
  const pullsPath = `${repoPath(ctx, to)}/pulls`;
  // Our copy, whoever opened it: only a copy carries the marker that makes its body match.
  const findCreated = async () => {
    const open = await ctx.rest[to].request<Pull[]>(
      "GET",
      `${pullsPath}?state=all&head=${encodeURIComponent(`${ctx.repo[to].owner}:${head}`)}`,
    );
    return open.find(
      (pull) => pull.title === fields.title && pull.body === fields.body,
    );
  };
  const author =
    source.user.id === undefined
      ? null
      : await ctx.authorRest(from, source.user.id, to);
  let created: {
    number: number;
    html_url: string;
    user?: { login: string };
  } | null = null;
  try {
    if (author)
      created = await createOnce(
        ctx,
        to,
        pullsPath,
        fields,
        findCreated,
        author,
      ).catch((error: unknown) => {
        // The author may not be allowed to open pull requests there, or revoked us since; the app still can.
        if (
          error instanceof RestError &&
          [401, 403, 404].includes(error.status)
        )
          return null;
        throw error;
      });
    created ??= await createOnce(ctx, to, pullsPath, fields, findCreated);
  } catch (error) {
    // 422 is the host refusing this pull request, such as "No commits between" for one merged before the first sync.
    if (!(error instanceof RestError) || error.status !== 422) throw error;
    await skipped(
      ctx,
      to,
      "pull",
      `${SIDE_NAME[from]} pull request #${source.number} was not copied`,
      error,
    );
    return;
  }
  const ids =
    from === "ghost"
      ? { ghostId: String(source.number), githubId: String(created.number) }
      : { ghostId: String(created.number), githubId: String(source.number) };
  await ctx.store.saveLink({
    syncId: ctx.sync.id,
    kind: "pull",
    ghostRestId: null,
    ...ids,
    synced: pullFields(source),
  });
  const openedBy =
    created.user && created.user.login !== ctx.bot[to]
      ? `, opened by @${created.user.login}`
      : "";
  await done(
    ctx,
    to,
    "pull",
    `Copied ${SIDE_NAME[from]} pull request #${source.number} as #${created.number}${openedBy}`,
  );
  if (source.labels?.length)
    await setLabels(ctx, to, created.number, source.labels);
  if (source.state === "closed") {
    await ctx.rest[to].request("PATCH", `${pullsPath}/${created.number}`, {
      state: "closed",
    });
    await done(
      ctx,
      to,
      "pull",
      `Closed ${SIDE_NAME[to]} pull request #${created.number}`,
    );
  }
  await noteLink(ctx, from, source, created);
}

/** Sets the copy's labels to exactly the source's, creating missing label definitions first. */
async function setLabels(
  ctx: SyncContext,
  to: Side,
  number: number,
  wanted: Label[],
) {
  for (const label of wanted) await ensureLabel(ctx, to, label);
  await ctx.rest[to].request("PATCH", `${repoPath(ctx, to)}/issues/${number}`, {
    labels: wanted.map((label) => label.name),
  });
}
