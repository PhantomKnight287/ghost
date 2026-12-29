import { RateLimitedError, RestError } from "../rest.ts";
import { other, SIDE_NAME, type Side } from "../side.ts";
import type { Link, LinkKind, SyncedFields } from "../store.ts";
import { repoPath, type SyncContext } from "./context.ts";
import {
  describeChanges,
  isNewer,
  mergeFields,
  pairedFields,
} from "./fields.ts";
import { isHistory } from "./history.ts";
import { syncRefs } from "./refs.ts";
import { keyOf } from "./reviews.ts";
import { createOnce, done, isNotFound, skipped } from "./write.ts";

const SIDES: Side[] = ["ghost", "github"];

type Asset = {
  id: number;
  name: string;
  label: string | null;
  /** Anything but `uploaded` is an upload still running, or one that died. */
  state: string;
  content_type: string;
  size: number;
  updated_at?: string;
  uploader: { login: string } | null;
};
type Release = {
  id: number;
  node_id: string;
  tag_name: string;
  name: string | null;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  updated_at?: string;
  /** A URI template ending in `{?name,label}`. */
  upload_url: string;
  author: { login: string } | null;
  assets: Asset[];
};

/** An empty title and one that repeats the tag both read as the tag, on either host. */
const releaseFields = (release: Release) => {
  const name = release.name?.trim();
  return {
    title: name && name !== release.tag_name ? name : null,
    body: release.body || null,
    prerelease: release.prerelease,
  };
};
const assetFields = (asset: Asset) => ({
  name: asset.name,
  label: asset.label || null,
});

const releasesPath = (ctx: SyncContext, side: Side, rest = "") =>
  `${repoPath(ctx, side)}/releases${rest}`;
/** The id `side`'s REST API knows a linked release by. */
const restIdOn = (link: Link, side: Side) =>
  Number(side === "ghost" ? link.ghostRestId : link.githubId);
const called = (side: Side, tag: string) => `${SIDE_NAME[side]} release ${tag}`;

async function read(ctx: SyncContext, side: Side, rest: string) {
  try {
    return await ctx.rest[side].request<Release>(
      "GET",
      releasesPath(ctx, side, rest),
    );
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** Both hosts answer published releases only when asked by tag. */
const readPublished = (ctx: SyncContext, side: Side, tag: string) =>
  read(ctx, side, `/tags/${encodeURIComponent(tag)}`);

/** Every reconcile looks at every release again, so what stays wrong is logged the first time only. */
async function noteOnce(
  ctx: SyncContext,
  to: Side,
  summary: string,
  error: unknown,
) {
  if (!(await ctx.store.hasActivity(ctx.sync.id, summary)))
    await skipped(ctx, to, "release", summary, error);
}

/** Runs one write, answering whether it landed. A failure is noted as `summary` rather than thrown, so one refused file never holds up the rest; the next reconcile tries it again. */
async function attempt(
  ctx: SyncContext,
  to: Side,
  summary: string,
  write: () => Promise<void>,
) {
  try {
    await write();
    return true;
  } catch (error) {
    if (error instanceof RateLimitedError) throw error;
    // A refused token is the installation's problem, not this item's.
    if (error instanceof RestError && error.status === 401) throw error;
    await noteOnce(ctx, to, summary, error);
    return false;
  }
}

/** Copies whatever fields moved on either side of a linked pair onto the other, through `write`. */
async function followBoth(
  ctx: SyncContext,
  link: Link,
  items: Record<Side, { updated_at?: string }>,
  start: Record<Side, SyncedFields>,
  write: (to: Side, changes: SyncedFields) => Promise<void>,
) {
  const fields = { ...start };
  let synced = link.synced;
  for (const from of SIDES) {
    const to = other(from);
    const { write: changes, agreed } = mergeFields(
      from,
      fields[from],
      fields[to],
      synced,
      isNewer(items[from], items[to]),
    );
    if (Object.keys(changes).length > 0) {
      await write(to, changes);
      fields[to] = { ...fields[to], ...changes };
    }
    synced = agreed;
  }
  await ctx.store.saveLink({ ...link, synced });
}

const saveAssetLink = (ctx: SyncContext, pair: Record<Side, Asset>) =>
  ctx.store.saveLink({
    syncId: ctx.sync.id,
    kind: "release_asset",
    ghostId: String(pair.ghost.id),
    ghostRestId: null,
    githubId: String(pair.github.id),
    // GitHub replaces spaces and other special characters in a file's name; each side keeps its own spelling.
    synced: pairedFields({
      ghost: assetFields(pair.ghost),
      github: assetFields(pair.github),
    }),
  });

async function copyAsset(
  ctx: SyncContext,
  from: Side,
  asset: Asset,
  target: Release,
) {
  const to = other(from);
  // GitHub keeps the name of an upload that died until someone deletes it.
  const dead = target.assets.find(
    (each) =>
      each.name === asset.name &&
      each.state !== "uploaded" &&
      each.uploader?.login === ctx.bot[to],
  );
  if (dead)
    await ctx.rest[to].request(
      "DELETE",
      releasesPath(ctx, to, `/assets/${dead.id}`),
    );
  const query = new URLSearchParams({
    name: asset.name,
    ...(asset.label && { label: asset.label }),
  });
  const copy = await ctx.rest[to].upload<Asset>(
    `${target.upload_url.replace(/\{.*$/, "")}?${query}`,
    {
      body: await ctx.rest[from].download(
        releasesPath(ctx, from, `/assets/${asset.id}`),
      ),
      type: asset.content_type || "application/octet-stream",
      size: asset.size,
    },
  );
  await saveAssetLink(
    ctx,
    from === "ghost"
      ? { ghost: asset, github: copy }
      : { ghost: copy, github: asset },
  );
  await done(
    ctx,
    to,
    "release",
    `Copied ${asset.name} to ${called(to, target.tag_name)}`,
  );
}

/** Brings the files of a linked pair into agreement: deletions first, so a file replaced under its own name frees that name, then renames, then files only one side has. */
async function syncAssets(ctx: SyncContext, releases: Record<Side, Release>) {
  const assets = {
    ghost: releases.ghost.assets.filter((each) => each.state === "uploaded"),
    github: releases.github.assets.filter((each) => each.state === "uploaded"),
  };
  const linkOf = (side: Side, asset: Asset) =>
    ctx.store.findLink(ctx.sync.id, "release_asset", side, String(asset.id));

  for (const side of SIDES) {
    const gone = other(side);
    for (const asset of assets[side]) {
      const link = await linkOf(side, asset);
      if (!link) continue;
      const half = gone === "ghost" ? link.ghostId : link.githubId;
      if (assets[gone].some((each) => String(each.id) === half)) continue;
      const what = `${asset.name} from ${called(side, releases[side].tag_name)}`;
      const deleted = await attempt(
        ctx,
        side,
        `Could not delete ${what}`,
        async () => {
          await ctx.rest[side].request(
            "DELETE",
            releasesPath(ctx, side, `/assets/${asset.id}`),
          );
          await ctx.store.deleteLink(
            ctx.sync.id,
            "release_asset",
            side,
            String(asset.id),
          );
          await done(ctx, side, "release", `Deleted ${what}`);
        },
      );
      if (deleted) assets[side] = assets[side].filter((each) => each !== asset);
    }
  }

  for (const ghost of assets.ghost) {
    const link = await linkOf("ghost", ghost);
    const github = assets.github.find(
      (each) => String(each.id) === link?.githubId,
    );
    if (!link || !github) continue;
    await attempt(ctx, "github", `Could not rename ${ghost.name}`, () =>
      followBoth(
        ctx,
        link,
        { ghost, github },
        { ghost: assetFields(ghost), github: assetFields(github) },
        async (to, changes) => {
          await ctx.rest[to].request(
            "PATCH",
            releasesPath(ctx, to, `/assets/${{ ghost, github }[to].id}`),
            {
              ...("name" in changes && { name: changes.name }),
              ...("label" in changes && { label: changes.label ?? "" }),
            },
          );
          await done(
            ctx,
            to,
            "release",
            `Renamed ${{ ghost, github }[to].name} on ${called(to, releases[to].tag_name)}`,
          );
        },
      ),
    );
  }

  const plain = (name: string) => name.replace(/[^a-z0-9]+/gi, ".");
  for (const from of SIDES) {
    const to = other(from);
    for (const asset of assets[from]) {
      if (await linkOf(from, asset)) continue;
      const twin =
        assets[to].find((each) => each.name === asset.name) ??
        assets[to].find(
          (each) =>
            each.size === asset.size && plain(each.name) === plain(asset.name),
        );
      const what = `${asset.name} to ${called(to, releases[to].tag_name)}`;
      if (!twin) {
        await attempt(ctx, to, `Could not copy ${what}`, () =>
          copyAsset(ctx, from, asset, releases[to]),
        );
      } else if (twin.size === asset.size && !(await linkOf(to, twin))) {
        await saveAssetLink(
          ctx,
          from === "ghost"
            ? { ghost: asset, github: twin }
            : { ghost: twin, github: asset },
        );
      } else {
        await noteOnce(
          ctx,
          to,
          `Did not copy ${what}`,
          `A different file is already there under that name, so each side keeps its own`,
        );
      }
    }
  }
}

/** Links two releases that were not linked before. Their files' old links go first: one left from an earlier pairing would read as a file someone deleted. */
async function linkReleases(
  ctx: SyncContext,
  releases: Record<Side, Release>,
  extra: { synced: SyncedFields; pairedAt?: Date },
) {
  for (const side of SIDES)
    for (const asset of releases[side].assets)
      await ctx.store.deleteLink(
        ctx.sync.id,
        "release_asset",
        side,
        String(asset.id),
      );
  await ctx.store.saveLink({
    syncId: ctx.sync.id,
    kind: "release",
    ghostId: keyOf("ghost", releases.ghost),
    ghostRestId: String(releases.ghost.id),
    githubId: String(releases.github.id),
    ...extra,
  });
}

/** Whether both sides hold the release's tag at the same commit, after syncing it, so neither host makes a tag of its own for the copy. */
async function tagIsSynced(ctx: SyncContext, release: Release) {
  const ref = `refs/tags/${release.tag_name}`;
  const refs = await syncRefs(ctx, [ref], release.published_at ?? undefined);
  const sha = refs.ghost.get(ref);
  return sha !== undefined && sha === refs.github.get(ref);
}

/** Brings one published release and its counterpart into agreement, creating or pairing the counterpart when there is no `link` yet. */
async function copyRelease(
  ctx: SyncContext,
  from: Side,
  source: Release,
  target: Release | null,
  link: Link | null,
): Promise<void> {
  const to = other(from);
  const tag = source.tag_name;

  if (link) {
    // A draft stays on its own side, and so does taking a release back to one.
    if (!target || target.draft) {
      await noteOnce(
        ctx,
        to,
        `${called(to, tag)}, the copy of the ${SIDE_NAME[from]} one, is a draft or gone`,
        "Left as it is",
      );
      return;
    }
    const releases =
      from === "ghost"
        ? { ghost: source, github: target }
        : { ghost: target, github: source };
    if (target.tag_name !== tag) {
      // Only GitHub can move a release to another tag, so Ghost's is made again on the new one.
      const { ghost, github } = releases;
      await ctx.rest.ghost.request(
        "DELETE",
        releasesPath(ctx, "ghost", `/${ghost.id}`),
      );
      await ctx.store.deleteLink(
        ctx.sync.id,
        "release",
        "github",
        String(github.id),
      );
      await done(
        ctx,
        "ghost",
        "release",
        `Deleted ${called("ghost", ghost.tag_name)}, as GitHub moved it to ${github.tag_name}`,
      );
      return copyRelease(
        ctx,
        "github",
        github,
        await readPublished(ctx, "ghost", github.tag_name),
        null,
      );
    }
    await attempt(ctx, to, `Could not copy an edit of release ${tag}`, () =>
      followBoth(
        ctx,
        link,
        releases,
        {
          ghost: releaseFields(releases.ghost),
          github: releaseFields(releases.github),
        },
        async (side, { title, ...changes }) => {
          await ctx.rest[side].request(
            "PATCH",
            releasesPath(ctx, side, `/${releases[side].id}`),
            {
              ...(title !== undefined && { name: title ?? "" }),
              ...("body" in changes && { body: changes.body ?? "" }),
              // A host may mark a release that stops being a pre-release as the latest; `followLatest` decides that.
              ...("prerelease" in changes && {
                prerelease: changes.prerelease,
                ...(!changes.prerelease && { make_latest: "false" }),
              }),
            },
          );
          for (const summary of describeChanges(
            title === undefined ? changes : { title: title ?? tag, ...changes },
            called(side, tag),
          ))
            await done(ctx, side, "release", summary);
        },
      ),
    );
    await syncAssets(ctx, releases);
    return;
  }

  if (target) {
    const releases =
      from === "ghost"
        ? { ghost: source, github: target }
        : { ghost: target, github: source };
    await linkReleases(ctx, releases, {
      synced: pairedFields({
        ghost: releaseFields(releases.ghost),
        github: releaseFields(releases.github),
      }),
      pairedAt: new Date(),
    });
    await done(ctx, to, "release", `Paired release ${tag} with its twin`);
    await syncAssets(ctx, releases);
    return;
  }

  // Our own copy, whose original's link is gone.
  if (source.author?.login === ctx.bot[from]) return;
  if (!(await tagIsSynced(ctx, source))) {
    await noteOnce(
      ctx,
      to,
      `${called(from, tag)} waits for its tag`,
      `The tag is not at the same commit on both sides`,
    );
    return;
  }
  const fields = releaseFields(source);
  const created = await createOnce<Release>(
    ctx,
    to,
    releasesPath(ctx, to),
    {
      tag_name: tag,
      name: fields.title ?? "",
      body: fields.body ?? "",
      prerelease: fields.prerelease,
      make_latest: "false",
    },
    async () => (await readPublished(ctx, to, tag)) ?? undefined,
  );
  const releases =
    from === "ghost"
      ? { ghost: source, github: created }
      : { ghost: created, github: source };
  await linkReleases(ctx, releases, { synced: fields });
  await done(ctx, to, "release", `Copied ${called(from, tag)}`);
  await syncAssets(ctx, releases);
}

type LatestMove = { from: Side; latest: Record<Side, Release | null> };

/** Which side's latest release moved from the one last agreed on; null when neither did. Read before anything is copied, since a new copy can move a host's own mark. */
async function movedLatest(ctx: SyncContext): Promise<LatestMove | null> {
  const latest = {
    ghost: await read(ctx, "ghost", "/latest"),
    github: await read(ctx, "github", "/latest"),
  };
  const agreed = await ctx.store.findLatestRelease(ctx.sync.id);
  const moved = SIDES.filter(
    (side) =>
      latest[side] && latest[side].id !== (agreed && restIdOn(agreed, side)),
  );
  // With both moved, a copy we made says nothing about what a person chose; of two that do, the newest wins.
  const chosen = moved.filter(
    (side) => latest[side]?.author?.login !== ctx.bot[side],
  );
  const publishedAt = (side: Side) =>
    Date.parse(latest[side]?.published_at ?? "") || 0;
  const [from] = (chosen.length > 0 && moved.length > 1 ? chosen : moved).sort(
    (a, b) => publishedAt(b) - publishedAt(a),
  );
  return from ? { from, latest } : null;
}

/** Marks the counterpart of the release that became the latest. Nothing is agreed until the mark lands, so a copy still waiting for its tag is marked once it exists. */
async function followLatest(ctx: SyncContext, move: LatestMove | null) {
  const source = move?.latest[move.from];
  if (!move || !source) return;
  const { from, latest } = move;
  const to = other(from);
  const find = () =>
    ctx.store.findLink(ctx.sync.id, "release", from, keyOf(from, source));
  const link = await find();
  if (!link) return;
  if (latest[to]?.id !== restIdOn(link, to)) {
    const what = `${called(to, source.tag_name)} as the latest`;
    const marked = await attempt(
      ctx,
      to,
      `Could not mark ${what}`,
      async () => {
        await ctx.rest[to].request(
          "PATCH",
          releasesPath(ctx, to, `/${restIdOn(link, to)}`),
          { make_latest: "true" },
        );
        await done(ctx, to, "release", `Marked ${what}`);
      },
    );
    if (!marked) return;
  }
  const previous = await ctx.store.findLatestRelease(ctx.sync.id);
  if (previous)
    await ctx.store.saveLink({
      ...previous,
      synced: { ...previous.synced, latest: false },
    });
  const current = await find();
  if (current)
    await ctx.store.saveLink({
      ...current,
      synced: { ...current.synced, latest: true },
    });
}

/** Copies the release `from` published on `tag`: its title, notes, pre-release mark and files, and whether it is the latest. */
export async function syncRelease(ctx: SyncContext, from: Side, tag: string) {
  const to = other(from);
  const move = await movedLatest(ctx);
  const source = await readPublished(ctx, from, tag);
  if (source) {
    const link = await ctx.store.findLink(
      ctx.sync.id,
      "release",
      from,
      keyOf(from, source),
    );
    const target = link
      ? await read(ctx, to, `/${restIdOn(link, to)}`)
      : await readPublished(ctx, to, tag);
    await attempt(ctx, to, `${called(from, tag)} not synced`, () =>
      copyRelease(ctx, from, source, target, link),
    );
  }
  await followLatest(ctx, move);
}

/** Deletes the counterpart of a deleted release, files included. Both hosts keep the tag. */
export async function deleteRelease(ctx: SyncContext, from: Side, key: string) {
  const kind: LinkKind = "release";
  const link = await ctx.store.findLink(ctx.sync.id, kind, from, key);
  if (!link) return;
  const to = other(from);
  const move = await movedLatest(ctx);
  const target = await read(ctx, to, `/${restIdOn(link, to)}`);
  if (target) {
    await ctx.rest[to].request(
      "DELETE",
      releasesPath(ctx, to, `/${target.id}`),
    );
    await done(ctx, to, "release", `Deleted ${called(to, target.tag_name)}`);
  }
  await ctx.store.deleteLink(ctx.sync.id, kind, from, key);
  await followLatest(ctx, move);
}

/** Every published release on both sides, oldest first, so copies list in the order their originals do. Neither host tells of a file added or removed, so this is also what carries those. */
export async function reconcileReleases(ctx: SyncContext) {
  const move = await movedLatest(ctx);
  const lists: Record<Side, Release[]> = { ghost: [], github: [] };
  for (const side of SIDES)
    for await (const release of ctx.rest[side].paginate<Release>(
      releasesPath(ctx, side, "?per_page=100"),
    ))
      lists[side].push(release);

  const seen = new Set<Release>();
  for (const from of SIDES) {
    const to = other(from);
    const published = lists[from]
      .filter((release) => !release.draft)
      .sort(
        (a, b) =>
          Date.parse(a.published_at ?? "") - Date.parse(b.published_at ?? ""),
      );
    for (const source of published) {
      if (seen.has(source)) continue;
      const link = await ctx.store.findLink(
        ctx.sync.id,
        "release",
        from,
        keyOf(from, source),
      );
      if (!link && isHistory(ctx, null, source.published_at ?? undefined))
        continue;
      const target =
        lists[to].find((release) =>
          link
            ? release.id === restIdOn(link, to)
            : !release.draft && release.tag_name === source.tag_name,
        ) ?? null;
      if (target) seen.add(target);
      await attempt(
        ctx,
        to,
        `${called(from, source.tag_name)} not synced`,
        () => copyRelease(ctx, from, source, target, link),
      );
      // Moved to another tag, which deleted Ghost's; what now stands on the old tag must not pair with it.
      if (target && target.tag_name !== source.tag_name)
        lists.ghost = lists.ghost.filter(
          (release) => release !== source && release !== target,
        );
    }
  }
  await followLatest(ctx, move);
}
