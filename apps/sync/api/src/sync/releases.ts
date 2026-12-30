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
  /** `sha256:<hex>`; null on Ghost, and on files GitHub took before it kept digests. */
  digest?: string | null;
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

/** A file's name as near as GitHub's rewriting of special characters lets two spellings be compared. */
const plain = (name: string) => name.replace(/[^a-z0-9]+/gi, ".");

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

/** Sends one file to `target`, answering the copy. Linking the two is the caller's. */
async function transfer(
  ctx: SyncContext,
  from: Side,
  asset: Asset,
  target: Release,
) {
  const to = other(from);
  // GitHub keeps the name of an upload that died until someone deletes it.
  const dead = target.assets.find(
    (each) =>
      plain(each.name) === plain(asset.name) &&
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
  const body = await ctx.rest[from].download(
    releasesPath(ctx, from, `/assets/${asset.id}`),
  );
  let copy: Asset;
  try {
    copy = await ctx.rest[to].upload<Asset>(
      `${target.upload_url.replace(/\{.*$/, "")}?${query}`,
      {
        body,
        type: asset.content_type || "application/octet-stream",
        size: asset.size,
      },
    );
  } catch (error) {
    // A refusal can come before the file is read, which would leave its download open; one already being read cannot be cancelled and ends with the request.
    await body.cancel().catch(() => {});
    throw error;
  }
  await done(
    ctx,
    to,
    "release",
    `Copied ${asset.name} to ${called(to, target.tag_name)}`,
  );
  return copy;
}

/** Pairs of files read and found to differ, so a reconcile does not download both again every time; a restart reads them once more. */
const knownToDiffer = new Set<string>();

async function digestOf(ctx: SyncContext, side: Side, asset: Asset) {
  if (asset.digest) return asset.digest;
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of await ctx.rest[side].download(
    releasesPath(ctx, side, `/assets/${asset.id}`),
  ))
    hash.update(chunk);
  return `sha256:${hash.digest("hex")}`;
}

/** Whether two files hold the same bytes. Linked files are deleted together, so a matching name and size is not enough. */
async function sameContent(ctx: SyncContext, pair: Record<Side, Asset>) {
  const key = `${ctx.sync.id} ${pair.ghost.id} ${pair.github.id}`;
  if (pair.ghost.size !== pair.github.size || knownToDiffer.has(key))
    return false;
  const same =
    (await digestOf(ctx, "ghost", pair.ghost)) ===
    (await digestOf(ctx, "github", pair.github));
  if (!same) knownToDiffer.add(key);
  return same;
}

const uploaded = (release: Release) =>
  release.assets.filter((each) => each.state === "uploaded");

/** Brings the files of a linked pair into agreement: deletions first, so a file replaced under its own name frees that name, then renames, then files only one side has. Answers whether it is done: false when a copy failed for a reason that may pass, not one the host refused. */
async function syncAssets(ctx: SyncContext, releases: Record<Side, Release>) {
  let settled = true;
  const assets = {
    ghost: uploaded(releases.ghost),
    github: uploaded(releases.github),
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

  for (const from of SIDES) {
    const to = other(from);
    for (const asset of assets[from]) {
      if (await linkOf(from, asset)) continue;
      const what = `${asset.name} to ${called(to, releases[to].tag_name)}`;
      await attempt(ctx, to, `Could not copy ${what}`, async () => {
        const pairWith = (half: Asset) =>
          from === "ghost"
            ? { ghost: asset, github: half }
            : { ghost: half, github: asset };
        const named = assets[to].find((each) => each.name === asset.name);
        const alike = assets[to].filter(
          (each) => each !== named && plain(each.name) === plain(asset.name),
        );
        for (const half of named ? [named, ...alike] : alike)
          if (
            !(await linkOf(to, half)) &&
            (await sameContent(ctx, pairWith(half)))
          )
            return saveAssetLink(ctx, pairWith(half));
        if (!named)
          return saveAssetLink(
            ctx,
            pairWith(
              await transfer(ctx, from, asset, releases[to]).catch((error) => {
                if (
                  !(error instanceof RestError) ||
                  error.status >= 500 ||
                  error.status === 408
                )
                  settled = false;
                throw error;
              }),
            ),
          );
        await noteOnce(
          ctx,
          to,
          `Did not copy ${what}`,
          "A different file is already there under that name, so each side keeps its own",
        );
      });
    }
  }
  return settled;
}

/** Forgets which files `releases` were paired with. */
async function forgetAssets(ctx: SyncContext, releases: Record<Side, Release>) {
  for (const side of SIDES)
    for (const asset of releases[side].assets)
      await ctx.store.deleteLink(
        ctx.sync.id,
        "release_asset",
        side,
        String(asset.id),
      );
}

/** Links two releases that were not linked before. Their files' old links go first: one left from an earlier pairing would read as a file someone deleted. */
async function linkReleases(
  ctx: SyncContext,
  releases: Record<Side, Release>,
  extra: { synced: SyncedFields; pairedAt?: Date },
) {
  await forgetAssets(ctx, releases);
  await ctx.store.saveLink({
    syncId: ctx.sync.id,
    kind: "release",
    ghostId: keyOf("ghost", releases.ghost),
    ghostRestId: String(releases.ghost.id),
    githubId: String(releases.github.id),
    ...extra,
  });
}

/** Whether both sides hold the release's tag at the same commit, syncing it first when they do not. Until then neither host may make a tag of its own for a copy, and a file built for one commit must not land on a release of another. */
async function tagAgrees(ctx: SyncContext, from: Side, release: Release) {
  const ref = `refs/tags/${release.tag_name}`;
  const agree = (refs: Record<Side, Map<string, string>> | undefined) =>
    refs?.ghost.has(ref) && refs.ghost.get(ref) === refs.github.get(ref);
  if (
    agree(ctx.fetched?.refs) ||
    agree(await syncRefs(ctx, [ref], release.published_at ?? undefined))
  )
    return true;
  await noteOnce(
    ctx,
    other(from),
    `${called(from, release.tag_name)} waits for its tag`,
    "The tag is not at the same commit on both sides",
  );
  return false;
}

/** Makes `source` on `to`: as a draft when it has files, since a release can refuse them once published and nobody should be told of one without them. A draft an interrupted run left is brought up to date and used again. */
async function create(
  ctx: SyncContext,
  to: Side,
  source: Release,
  draft: boolean,
) {
  const fields = releaseFields(source);
  const body = {
    tag_name: source.tag_name,
    name: fields.title ?? "",
    body: fields.body ?? "",
    draft,
    prerelease: fields.prerelease,
    make_latest: "false",
  };
  const left = draft && (await ownDraft(ctx, to, source.tag_name));
  if (left)
    return ctx.rest[to].request<Release>(
      "PATCH",
      releasesPath(ctx, to, `/${left.id}`),
      body,
    );
  return createOnce<Release>(ctx, to, releasesPath(ctx, to), body, async () =>
    draft
      ? ownDraft(ctx, to, source.tag_name)
      : ((await readPublished(ctx, to, source.tag_name)) ?? undefined),
  );
}

/** The draft an interrupted run left on `tag`. */
async function ownDraft(ctx: SyncContext, side: Side, tag: string) {
  for await (const release of ctx.rest[side].paginate<Release>(
    releasesPath(ctx, side, "?per_page=100"),
  ))
    if (
      release.draft &&
      release.tag_name === tag &&
      release.author?.login === ctx.bot[side]
    )
      return release;
}

/** Sends GitHub whatever was put on the old Ghost release since its replacement was begun. Answers GitHub's release with it, or null while something could not be sent. */
async function rescueFiles(ctx: SyncContext, old: Release, github: Release) {
  const there = uploaded(github);
  for (const asset of uploaded(old)) {
    const what = `${asset.name} from ${called("ghost", old.tag_name)}`;
    const safe = await attempt(
      ctx,
      "github",
      `Could not move ${what}`,
      async () => {
        const twin = there.find(
          (each) => plain(each.name) === plain(asset.name),
        );
        if (!twin) there.push(await transfer(ctx, "ghost", asset, github));
        else if (!(await sameContent(ctx, { ghost: asset, github: twin })))
          throw new Error("A different file is already there under that name");
      },
    );
    if (!safe) return null;
  }
  return { ...github, assets: there };
}

/** Gives a copy made as a draft its files, publishes it, and only then deletes the release it `replaces`. The link says `staged` until all of that is done, so an interrupted run is picked up where it stopped. */
async function finishCopy(
  ctx: SyncContext,
  to: Side,
  releases: Record<Side, Release>,
) {
  const link = await ctx.store.findLink(
    ctx.sync.id,
    "release",
    to,
    keyOf(to, releases[to]),
  );
  if (!link) return;
  const { staged: _staged, replaces, ...synced } = link.synced ?? {};
  const from = other(to);
  const copy = releases[to];
  // Only a Ghost release is ever replaced.
  const old =
    replaces === undefined ? null : await read(ctx, "ghost", `/${replaces}`);
  const source = old
    ? await rescueFiles(ctx, old, releases.github)
    : releases[from];
  if (!source) return;

  const linkOf = (id: number) =>
    ctx.store.findLink(ctx.sync.id, "release_asset", from, String(id));
  // A file the unfinished copy lacks is one still to send, never one someone deleted.
  for (const { id } of uploaded(source)) {
    const known = await linkOf(id);
    const half = to === "ghost" ? known?.ghostId : known?.githubId;
    if (half && !uploaded(copy).some((each) => String(each.id) === half))
      await ctx.store.deleteLink(
        ctx.sync.id,
        "release_asset",
        from,
        String(id),
      );
  }
  const settled = await syncAssets(
    ctx,
    to === "ghost"
      ? { ghost: copy, github: source }
      : { ghost: source, github: copy },
  );
  if (!settled) return;
  // The old release holds the only other copy, so it outlives any file the new one still lacks.
  if (old)
    for (const { id } of uploaded(source)) if (!(await linkOf(id))) return;

  if (copy.draft)
    await ctx.rest[to].request("PATCH", releasesPath(ctx, to, `/${copy.id}`), {
      draft: false,
      make_latest: String(synced.latest === true),
    });
  if (old) {
    // Copying can take a while; a file added meanwhile is carried over by the next run.
    const now = await read(ctx, "ghost", `/${old.id}`);
    if (
      now?.assets.some(({ id }) => !old.assets.some((each) => each.id === id))
    )
      return;
    if (now)
      await ctx.rest.ghost.request(
        "DELETE",
        releasesPath(ctx, "ghost", `/${old.id}`),
      );
  }
  await ctx.store.saveLink({ ...link, synced });
  await done(ctx, to, "release", `Copied ${called(from, copy.tag_name)}`);
}

/** Follows a release GitHub moved to another tag, which Ghost cannot do: makes it again there, and deletes the old one only once the new one has every file. */
async function moveTag(
  ctx: SyncContext,
  link: Link,
  releases: Record<Side, Release>,
) {
  if (!(await tagAgrees(ctx, "github", releases.github))) return;
  const old = releases.ghost;
  const keep = (reason: string) =>
    noteOnce(
      ctx,
      "ghost",
      `Kept ${called("ghost", old.tag_name)}, which GitHub moved to ${releases.github.tag_name}`,
      reason,
    );
  if (await readPublished(ctx, "ghost", releases.github.tag_name))
    return keep("Ghost already has a release on that tag");

  // Files only Ghost has reach GitHub here, and from there the new release.
  await syncAssets(ctx, releases);
  for (const { id } of uploaded(old))
    if (
      !(await ctx.store.findLink(
        ctx.sync.id,
        "release_asset",
        "ghost",
        String(id),
      ))
    )
      return keep("It has files that could not be copied to GitHub");

  const github = await read(ctx, "github", `/${releases.github.id}`);
  if (!github) return;
  const ghost = await create(ctx, "ghost", github, true);
  const copies = new Map<Asset, Asset>();
  for (const asset of uploaded(github)) {
    if (uploaded(ghost).some((each) => each.name === asset.name)) continue;
    // Left unlinked for now: the old release's files still hold the links.
    const copied = await attempt(
      ctx,
      "ghost",
      `Could not copy ${asset.name} to ${called("ghost", ghost.tag_name)}`,
      async () => {
        copies.set(asset, await transfer(ctx, "github", asset, ghost));
      },
    );
    if (!copied) return;
  }

  const fields = releaseFields(github);
  await linkReleases(
    ctx,
    { ghost, github },
    {
      synced: {
        ...fields,
        staged: true,
        replaces: String(old.id),
        latest: link.synced?.latest === true,
      },
    },
  );
  for (const [asset, copy] of copies)
    await saveAssetLink(ctx, { ghost: copy, github: asset });
  await finishCopy(ctx, "ghost", {
    ghost: { ...ghost, assets: [...ghost.assets, ...copies.values()] },
    github,
  });
}

/** Brings one published release and its counterpart into agreement, creating or pairing the counterpart when there is no `link` yet. */
async function copyRelease(
  ctx: SyncContext,
  from: Side,
  source: Release,
  found: Release | null,
  known: Link | null,
): Promise<void> {
  const to = other(from);
  const tag = source.tag_name;
  // One made again under the same tag stands in for a counterpart that is gone.
  const again = known && !found ? await readPublished(ctx, to, tag) : null;
  const target = found ?? again;
  const link = again ? null : known;

  if (link) {
    // A draft stays on its own side, and so does taking a release back to one.
    const staged = link.synced?.staged === true;
    if (!target || (target.draft && !staged)) {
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
    if (target.tag_name !== tag) return moveTag(ctx, link, releases);
    if (staged) {
      if (await tagAgrees(ctx, from, source))
        await finishCopy(ctx, to, releases);
    } else if (
      source.assets.length + target.assets.length > 0 &&
      (await tagAgrees(ctx, from, source))
    )
      await syncAssets(ctx, releases);
    return;
  }

  if (target) {
    // Still the other half of a release that moved to another tag, until that move is done.
    const taken = await ctx.store.findLink(
      ctx.sync.id,
      "release",
      to,
      keyOf(to, target),
    );
    if (taken && (await read(ctx, from, `/${restIdOn(taken, from)}`))) return;
    if (!(await tagAgrees(ctx, from, source))) return;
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
  // About to go: GitHub moved it to another tag, and its replacement is not finished.
  if (
    from === "ghost" &&
    (await ctx.store.listLinks(ctx.sync.id, "release")).some(
      ({ synced }) => synced?.replaces === String(source.id),
    )
  )
    return;
  if (!(await tagAgrees(ctx, from, source))) return;
  const staged = uploaded(source).length > 0;
  const created = await create(ctx, to, source, staged);
  const releases =
    from === "ghost"
      ? { ghost: source, github: created }
      : { ghost: created, github: source };
  await linkReleases(ctx, releases, {
    synced: { ...releaseFields(source), ...(staged && { staged }) },
  });
  if (staged) await finishCopy(ctx, to, releases);
  else await done(ctx, to, "release", `Copied ${called(from, tag)}`);
}

type LatestMove = { from: Side; latest: Record<Side, Release | null> };

/** Which side's latest release moved from the one last agreed on; null when neither did. `chosenOn` names a side where someone has just made the choice. Read before anything is copied, since a new copy can move a host's own mark. */
async function movedLatest(
  ctx: SyncContext,
  chosenOn?: Side,
): Promise<LatestMove | null> {
  const latest = {
    ghost: await read(ctx, "ghost", "/latest"),
    github: await read(ctx, "github", "/latest"),
  };
  const agreed = await ctx.store.findLatestRelease(ctx.sync.id);
  if (chosenOn && latest[chosenOn]) return { from: chosenOn, latest };
  const publishedAt = (release: Release | null | undefined) =>
    Date.parse(release?.published_at ?? "") || 0;
  const moved: Side[] = [];
  for (const side of SIDES) {
    const now = latest[side];
    if (!now || now.id === (agreed && restIdOn(agreed, side))) continue;
    // Taking the latest back to a draft hands its mark to an older release; that stays on its own side like the draft does.
    const before =
      agreed && (await read(ctx, side, `/${restIdOn(agreed, side)}`));
    if (
      before?.draft &&
      publishedAt(now) <=
        (publishedAt(before) || publishedAt(latest[other(side)]))
    )
      continue;
    moved.push(side);
  }
  // With both moved, a copy we made says nothing about what a person chose; of two that do, the newest wins.
  const chosen = moved.filter(
    (side) => latest[side]?.author?.login !== ctx.bot[side],
  );
  const [from] = (chosen.length > 0 && moved.length > 1 ? chosen : moved).sort(
    (a, b) => publishedAt(latest[b]) - publishedAt(latest[a]),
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
    // Downloads follow this mark, so it must not send them to another commit.
    if (!(await tagAgrees(ctx, from, source))) return;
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
        // Ghost accepts this for a draft and leaves the mark where it was.
        if ((await read(ctx, to, "/latest"))?.id !== restIdOn(link, to))
          throw new Error("The host kept another release as the latest");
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
export async function syncRelease(
  ctx: SyncContext,
  from: Side,
  tag: string,
  madeLatest = false,
) {
  const to = other(from);
  const move = await movedLatest(ctx, madeLatest ? from : undefined);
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
  const replaces = link.synced?.replaces;
  const old =
    typeof replaces === "string" ? await read(ctx, to, `/${replaces}`) : null;
  const doomed = [
    target && (!target.draft || link.synced?.staged === true) ? target : null,
    // Moved to another tag but not finished, so the old Ghost release is still there.
    old && !old.draft ? old : null,
  ];
  for (const release of doomed) {
    if (!release) continue;
    await ctx.rest[to].request(
      "DELETE",
      releasesPath(ctx, to, `/${release.id}`),
    );
    for (const { id } of release.assets)
      await ctx.store.deleteLink(ctx.sync.id, "release_asset", to, String(id));
    await done(ctx, to, "release", `Deleted ${called(to, release.tag_name)}`);
  }
  await ctx.store.deleteLink(ctx.sync.id, kind, from, key);
  await followLatest(ctx, move);
}

/** Drops the links of releases and files neither side has any more, such as a pair deleted on both before either deletion was handled. */
async function forgetGone(ctx: SyncContext, lists: Record<Side, Release[]>) {
  for (const kind of ["release", "release_asset"] as const) {
    const idsOn = (side: Side) => {
      const items: { id: number }[] =
        kind === "release"
          ? lists[side]
          : lists[side].flatMap((each) => each.assets);
      return new Set(items.map(({ id }) => String(id)));
    };
    const there = { ghost: idsOn("ghost"), github: idsOn("github") };
    for (const link of await ctx.store.listLinks(ctx.sync.id, kind))
      if (
        !there.ghost.has(link.ghostRestId ?? link.ghostId) &&
        !there.github.has(link.githubId)
      )
        await ctx.store.deleteLink(ctx.sync.id, kind, "ghost", link.ghostId);
  }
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

  await forgetGone(ctx, lists);
  const seen = new Set<Release>();
  // GitHub first: a move to another tag starts there, and must be done before the Ghost release it replaces is looked at.
  for (const from of ["github", "ghost"] as const) {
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
      // Replaced by one on another tag, just now or before an interruption.
      lists.ghost = lists.ghost.filter(
        ({ id }) =>
          (target?.tag_name === source.tag_name || id !== target?.id) &&
          String(id) !== link?.synced?.replaces,
      );
    }
  }
  await followLatest(ctx, move);
}
