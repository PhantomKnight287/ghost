import { beforeEach, describe, expect, test } from "bun:test";
import type { Rest } from "../src/rest.ts";
import type { Side } from "../src/side.ts";
import {
  BOTS,
  databaseUrl,
  startWorld,
  twoRepositories,
  type World,
} from "./harness.ts";

const REPO: Record<Side, string> = { ghost: "acme/app", github: "acme-gh/app" };

describe.skipIf(!databaseUrl)("releases", () => {
  let world: World;
  let main: string;
  let syncId: string;
  beforeEach(async () => {
    world = await startWorld(import.meta.file);
    twoRepositories(world);
    main = world.ghost.push(REPO.ghost, "main", "first");
    await world.settle();
  });

  const as = (side: Side): Rest => world.hosts[side].as("alice");
  const releases = (side: Side) => world.hosts[side].repo(REPO[side]).releases;
  const release = (side: Side, tag: string) =>
    releases(side).find((each) => each.tag === tag);
  /** What a reader sees of each release: its text, marks and files. */
  const view = (side: Side) =>
    releases(side)
      .map(({ tag, name, body, prerelease, assets }) => ({
        tag,
        name,
        body,
        prerelease,
        assets: assets.map((each) => `${each.name}: ${each.content}`).sort(),
      }))
      .sort((a, b) => a.tag.localeCompare(b.tag));
  const problems = async () =>
    (await world.store.listActivity(syncId, 100, { problems: true })).map(
      (entry) => entry.summary,
    );

  async function upload(
    side: Side,
    tag: string,
    name: string,
    content: string,
  ) {
    const { upload_url } = await as(side).request<{ upload_url: string }>(
      "GET",
      `/repos/${REPO[side]}/releases/${release(side, tag)?.id}`,
    );
    await as(side).upload(
      `${upload_url.split("{")[0]}?name=${encodeURIComponent(name)}`,
      {
        body: new Response(content).body as ReadableStream,
        type: "application/gzip",
        size: content.length,
      },
    );
  }
  /** As `gh release create` does with files: a draft, its files, then published. */
  async function publish(
    side: Side,
    tag: string,
    fields: object = {},
    files: Record<string, string> = {},
  ) {
    world.hosts[side].tag(REPO[side], tag, main);
    const path = `/repos/${REPO[side]}/releases`;
    const { id } = await as(side).request<{ id: number }>("POST", path, {
      tag_name: tag,
      draft: true,
      ...fields,
    });
    for (const [name, content] of Object.entries(files))
      await upload(side, tag, name, content);
    await as(side).request("PATCH", `${path}/${id}`, {
      draft: false,
      ...fields,
    });
  }
  const edit = (side: Side, tag: string, fields: object) =>
    as(side).request(
      "PATCH",
      `/repos/${REPO[side]}/releases/${release(side, tag)?.id}`,
      fields,
    );
  const remove = (side: Side, tag: string) =>
    as(side).request(
      "DELETE",
      `/repos/${REPO[side]}/releases/${release(side, tag)?.id}`,
    );
  const latest = () => [
    world.ghost.latest(REPO.ghost),
    world.github.latest(REPO.github),
  ];
  async function reconcile() {
    await world.server.queue.push(syncId, { kind: "reconcile" });
    await world.settle();
  }

  for (const [from, to] of [
    ["ghost", "github"],
    ["github", "ghost"],
  ] as const) {
    describe(`published on ${from}`, () => {
      beforeEach(async () => {
        syncId = await world.pair();
      });

      test("arrives with its title, notes, files and latest mark, and never echoes", async () => {
        await publish(
          from,
          "v1",
          { name: "One", body: "Notes" },
          { "app.tar.gz": "bytes", "sums.txt": "abc" },
        );
        await world.settle();
        expect(view(to)).toEqual([
          {
            tag: "v1",
            name: "One",
            body: "Notes",
            prerelease: false,
            assets: ["app.tar.gz: bytes", "sums.txt: abc"],
          },
        ]);
        expect(release(to, "v1")?.author).toBe(BOTS[to]);
        expect(release(to, "v1")?.assets[0]?.contentType).toBe(
          "application/gzip",
        );
        expect(latest()).toEqual(["v1", "v1"]);

        const before = structuredClone([releases("ghost"), releases("github")]);
        await reconcile();
        expect([releases("ghost"), releases("github")]).toEqual(before);
        expect(await problems()).toEqual([]);
      });

      test("a slash in the tag survives", async () => {
        await publish(from, "pkg/v1", { body: "Notes" });
        await world.settle();
        expect(view(to)).toMatchObject([{ tag: "pkg/v1", body: "Notes" }]);
      });

      test("edits carry over from either side", async () => {
        await publish(from, "v1", { name: "One", body: "Notes" });
        await world.settle();
        await edit(from, "v1", { name: "", body: "Better" });
        await world.settle();
        await edit(to, "v1", { prerelease: true });
        await world.settle();
        expect(view(from)).toEqual(view(to));
        expect(view(to)).toMatchObject([
          { name: "", body: "Better", prerelease: true },
        ]);
      });

      test("deleting either half deletes the other, and the tag stays", async () => {
        await publish(from, "v1");
        await publish(from, "v2");
        await world.settle();
        await remove(from, "v2");
        await world.settle();
        expect(view(to).map((each) => each.tag)).toEqual(["v1"]);
        expect(latest()).toEqual(["v1", "v1"]);
        await remove(to, "v1");
        await world.settle();
        expect(releases(from)).toEqual([]);
        expect(world.hosts[to].sha(REPO[to], "refs/tags/v2")).toBe(main);
      });

      test("a draft stays put until it is published", async () => {
        world.hosts[from].tag(REPO[from], "v1", main);
        await as(from).request("POST", `/repos/${REPO[from]}/releases`, {
          tag_name: "v1",
          draft: true,
        });
        await world.settle();
        await reconcile();
        expect(releases(to)).toEqual([]);
        await edit(from, "v1", { draft: false });
        await world.settle();
        expect(releases(to)).toHaveLength(1);
      });

      test("taking a release back to a draft leaves its copy published, noted once", async () => {
        await publish(from, "v1");
        await world.settle();
        await edit(from, "v1", { draft: true });
        await world.settle();
        await reconcile();
        await reconcile();
        expect(release(to, "v1")?.draft).toBe(false);
        expect(await problems()).toHaveLength(1);
      });

      test("the latest mark follows an explicit choice, not the newest release", async () => {
        await publish(from, "v2");
        await world.settle();
        await publish(from, "v1.1", { make_latest: "false" });
        await world.settle();
        expect(latest()).toEqual(["v2", "v2"]);
        await edit(to, "v1.1", { make_latest: "true" });
        await world.settle();
        expect(latest()).toEqual(["v1.1", "v1.1"]);
      });

      test("files added, replaced, renamed and deleted follow on the next reconcile", async () => {
        await publish(from, "v1", {}, { a: "1", b: "2", c: "3" });
        await world.settle();
        const path = `/repos/${REPO[from]}/releases/assets`;
        const [a, b, c] = release(from, "v1")?.assets ?? [];
        await as(from).request("DELETE", `${path}/${a?.id}`);
        await upload(from, "v1", "a", "new");
        await as(from).request("DELETE", `${path}/${b?.id}`);
        await as(from).request("PATCH", `${path}/${c?.id}`, {
          name: "renamed",
          label: "Label",
        });
        await upload(to, "v1", "d", "4");
        await reconcile();
        for (const side of [from, to])
          expect(view(side)[0]?.assets).toEqual([
            "a: new",
            "d: 4",
            "renamed: 3",
          ]);
        expect(
          release(to, "v1")?.assets.find((each) => each.name === "renamed")
            ?.label,
        ).toBe("Label");
        expect(await problems()).toEqual([]);
      });

      test("a refused file leaves the release and is tried again, noted once", async () => {
        world.hosts[to].settings.refuseUploads = true;
        await publish(from, "v1", { body: "Notes" }, { a: "1" });
        await world.settle();
        await reconcile();
        expect(view(to)).toMatchObject([{ body: "Notes", assets: [] }]);
        expect(await problems()).toHaveLength(1);
        world.hosts[to].settings.refuseUploads = false;
        await reconcile();
        expect(view(to)[0]?.assets).toEqual(["a: 1"]);
      });
    });
  }

  test("the first sync copies what is there in order, and pairs a release both sides have, adding the files one lacks", async () => {
    await publish("ghost", "v1", { body: "One" });
    await publish(
      "ghost",
      "v2",
      { body: "Two" },
      { "app.zip": "zip", "my app": "x" },
    );
    world.github.fetchFrom(REPO.github, world.ghost.repo(REPO.ghost).bare);
    await publish("github", "v2", { body: "Two, by hand" }, { "my.app": "x" });
    await publish("ghost", "v3-rc", { prerelease: true });
    syncId = await world.pair();

    expect(view("ghost").map((each) => each.body)).toEqual(["One", "Two", ""]);
    expect(view("github")).toEqual([
      { tag: "v1", name: "", body: "One", prerelease: false, assets: [] },
      {
        tag: "v2",
        name: "",
        body: "Two, by hand",
        prerelease: false,
        assets: ["app.zip: zip", "my.app: x"],
      },
      { tag: "v3-rc", name: "", body: "", prerelease: true, assets: [] },
    ]);
    expect(release("ghost", "v2")?.assets).toHaveLength(2);
    expect(latest()).toEqual(["v2", "v2"]);
    expect(await problems()).toEqual([]);
  });

  test("without history, only releases published from then on are copied", async () => {
    await publish("ghost", "v1");
    await world.settle();
    await Bun.sleep(5);
    syncId = await world.pair(REPO.ghost, REPO.github, { backfill: false });
    await reconcile();
    expect(releases("github")).toEqual([]);
    await publish("ghost", "v2");
    await reconcile();
    expect(view("github").map((each) => each.tag)).toEqual(["v2"]);
    expect(latest()).toEqual(["v2", "v2"]);
  });

  test("a release whose tag cannot sync waits, and neither side makes a tag", async () => {
    syncId = await world.pair();
    const next = world.github.push(REPO.github, "other", "elsewhere");
    world.github.tag(REPO.github, "v1", next);
    await publish("ghost", "v1");
    await world.settle();
    await reconcile();
    expect(releases("github")).toEqual([]);
    expect(await problems()).toContain("Ghost release v1 waits for its tag");
  });

  test("a release GitHub moves to another tag is made again on it, files kept on both sides", async () => {
    syncId = await world.pair();
    await publish("github", "v1", { body: "Notes" }, { a: "1" });
    await world.settle();
    world.github.tag(REPO.github, "v2", main);
    await edit("github", "v1", { tag_name: "v2" });
    await world.settle();
    await reconcile();
    for (const side of ["ghost", "github"] as const)
      expect(view(side)).toEqual([
        {
          tag: "v2",
          name: "",
          body: "Notes",
          prerelease: false,
          assets: ["a: 1"],
        },
      ]);
  });

  test("a release recreated while its webhooks were lost is paired again without losing files", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1", {}, { a: "1" });
    await world.settle();
    await remove("ghost", "v1");
    await publish("ghost", "v1");
    world.ghost.takeDeliveries();
    await reconcile();
    await reconcile();
    for (const side of ["ghost", "github"] as const)
      expect(view(side)[0]?.assets).toEqual(["a: 1"]);
  });

  for (const other of ["other", "two"])
    test(`a different file of the same name on each side is left alone, whatever its size: ${other}`, async () => {
      syncId = await world.pair();
      await publish("ghost", "v1");
      await world.settle();
      await upload("ghost", "v1", "a", "one");
      await upload("github", "v1", "a", other);
      await reconcile();
      const [asset] = release("ghost", "v1")?.assets ?? [];
      await as("ghost").request(
        "DELETE",
        `/repos/${REPO.ghost}/releases/assets/${asset?.id}`,
      );
      await reconcile();
      for (const side of ["ghost", "github"] as const)
        expect(view(side)[0]?.assets).toEqual([`a: ${other}`]);
    });

  test("deleting a release taken back to a draft leaves the published copy", async () => {
    syncId = await world.pair();
    for (const [side, tag] of [
      ["ghost", "v1"],
      ["github", "v2"],
    ] as const) {
      await publish(side, tag, {}, { a: "1" });
      await world.settle();
      await edit(side, tag, { draft: true });
      await world.settle();
      await remove(side, tag);
      await world.settle();
    }
    expect(view("github").map((each) => each.tag)).toEqual(["v1"]);
    expect(view("ghost").map((each) => each.tag)).toEqual(["v2"]);
  });

  test("deleting a release forgets its files too", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1", {}, { a: "1" });
    await world.settle();
    expect(await world.store.countLinks(syncId)).toMatchObject({
      release_asset: 1,
    });
    await remove("ghost", "v1");
    await world.settle();
    expect(await world.store.countLinks(syncId)).toEqual({});
  });

  test("a release or file deleted on both sides at once leaves no link behind", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1", {}, { a: "1" });
    await publish("ghost", "v2", {}, { b: "2", c: "3" });
    await world.settle();
    for (const side of ["ghost", "github"] as const) {
      const file = release(side, "v2")?.assets.find(({ name }) => name === "b");
      await as(side).request(
        "DELETE",
        `/repos/${REPO[side]}/releases/assets/${file?.id}`,
      );
      await remove(side, "v1");
    }
    await world.settle();
    await reconcile();
    expect(await world.store.countLinks(syncId)).toEqual({
      release: 1,
      release_asset: 1,
    });
  });

  test("a copy moved to another tag keeps its files and mark, and the old one stays until the tag syncs", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1", { body: "Notes" }, { a: "1" });
    await world.settle();
    await upload("ghost", "v1", "late", "2");
    world.ghost.tag(REPO.ghost, "v2", main);
    const elsewhere = world.github.push(REPO.github, "other", "elsewhere");
    world.github.tag(REPO.github, "v2", elsewhere);
    await edit("github", "v1", { tag_name: "v2" });
    await world.settle();
    expect(view("ghost")).toMatchObject([
      { tag: "v1", assets: ["a: 1", "late: 2"] },
    ]);

    world.github.tag(REPO.github, "v2", main);
    await world.settle();
    world.ghost.settings.refuseUploads = true;
    await reconcile();
    expect(release("ghost", "v1")?.assets).toHaveLength(2);
    expect(release("ghost", "v2")?.draft).toBe(true);
    world.ghost.settings.refuseUploads = false;
    const ids = () => release("github", "v2")?.assets.map(({ id }) => id);
    const before = ids();
    await reconcile();
    expect(ids()).toEqual(before);
    await reconcile();
    for (const side of ["ghost", "github"] as const)
      expect(view(side)).toMatchObject([
        { tag: "v2", body: "Notes", assets: ["a: 1", "late: 2"] },
      ]);
    expect(latest()).toEqual(["v2", "v2"]);
    expect(await world.store.countLinks(syncId)).toMatchObject({
      release: 1,
      release_asset: 2,
    });
  });

  test("the latest mark waits while the tag stands at different commits, but text and the pre-release mark carry over", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1");
    await publish("ghost", "v2");
    await world.settle();
    const [ours, theirs] = [
      world.ghost.push(REPO.ghost, "ours", "ours"),
      world.github.push(REPO.github, "theirs", "theirs"),
    ];
    world.ghost.tag(REPO.ghost, "v1", ours);
    world.github.tag(REPO.github, "v1", theirs);
    await edit("ghost", "v1", { body: "Notes", make_latest: "true" });
    await world.settle();
    expect(release("github", "v1")?.body).toBe("Notes");
    expect(latest()).toEqual(["v1", "v2"]);

    world.github.tag(REPO.github, "v1", ours);
    await world.settle();
    await reconcile();
    expect(latest()).toEqual(["v1", "v1"]);

    world.github.tag(REPO.github, "v1", theirs);
    world.ghost.tag(REPO.ghost, "v1", main);
    await edit("ghost", "v1", { prerelease: true });
    await world.settle();
    expect(release("github", "v1")?.prerelease).toBe(true);
  });

  test("files wait while the tag stands at different commits", async () => {
    await publish("ghost", "v1", {}, { a: "1" });
    const elsewhere = world.github.push(REPO.github, "other", "elsewhere");
    world.github.tag(REPO.github, "v1", elsewhere);
    await as("github").request("POST", `/repos/${REPO.github}/releases`, {
      tag_name: "v1",
    });
    syncId = await world.pair();
    expect(view("github")[0]?.assets).toEqual([]);
    expect(await problems()).toContain("Ghost release v1 waits for its tag");
  });

  test("a side that cannot take the latest mark does not take the other's back", async () => {
    syncId = await world.pair();
    await publish("github", "v1");
    await publish("github", "v2");
    await world.settle();
    await edit("github", "v1", { make_latest: "true" });
    await world.settle();
    await edit("ghost", "v2", { draft: true });
    await world.settle();
    await edit("github", "v2", { make_latest: "true" });
    await world.settle();
    await reconcile();
    await reconcile();
    expect(latest()).toEqual(["v1", "v2"]);
  });

  test("the old release outlives a replacement that cannot be published or filled", async () => {
    syncId = await world.pair();
    await publish("github", "v1", { body: "Notes" }, { a: "1" });
    await world.settle();
    world.github.tag(REPO.github, "v2", main);
    world.ghost.settings.refusePublishing = true;
    await edit("github", "v1", { tag_name: "v2" });
    await world.settle();
    expect(release("ghost", "v2")?.draft).toBe(true);
    const kept = () => {
      expect(release("ghost", "v1")).toMatchObject({
        draft: false,
        assets: [{ name: "a", content: "1" }],
      });
      expect(releases("github").map(({ tag }) => tag)).toEqual(["v2"]);
    };
    kept();

    // The file goes missing from the unfinished copy while its link stays.
    Object.assign(release("ghost", "v2") ?? {}, { assets: [] });
    world.ghost.settings.refusePublishing = false;
    world.ghost.settings.refuseUploads = true;
    await edit("ghost", "v1", { body: "Edited meanwhile" });
    await world.settle();
    await reconcile();
    kept();
    expect(view("github")[0]?.assets).toEqual(["a: 1"]);

    // Someone adds a file to the old release, and a different one under a name GitHub has.
    world.ghost.settings.refuseUploads = false;
    await upload("ghost", "v1", "late", "2");
    await upload("github", "v2", "clash", "theirs");
    await upload("ghost", "v1", "clash", "ours");
    await reconcile();
    expect(release("ghost", "v1")?.assets).toHaveLength(3);

    const clash = release("ghost", "v1")?.assets.find(
      ({ name }) => name === "clash",
    );
    await as("ghost").request(
      "DELETE",
      `/repos/${REPO.ghost}/releases/assets/${clash?.id}`,
    );
    await reconcile();
    expect(view("ghost")).toEqual(view("github"));
    expect(view("ghost")).toMatchObject([
      { tag: "v2", assets: ["a: 1", "clash: theirs", "late: 2"] },
    ]);
    expect(latest()).toEqual(["v2", "v2"]);
  });

  test("a move onto a tag another release still holds waits, mixing nothing", async () => {
    syncId = await world.pair();
    await publish("github", "v1", { body: "One" }, { a: "1" });
    await publish("github", "v2", { body: "Two" }, { a: "2" });
    await world.settle();
    world.github.tag(REPO.github, "v3", main);
    await edit("github", "v2", { tag_name: "v3" });
    await edit("github", "v1", { tag_name: "v2" });
    world.github.takeDeliveries();
    for (let i = 0; i < 3; i++) await reconcile();
    for (const side of ["ghost", "github"] as const)
      expect(view(side)).toMatchObject([
        { tag: "v2", body: "One", assets: ["a: 1"] },
        { tag: "v3", body: "Two", assets: ["a: 2"] },
      ]);
  });

  test("an interrupted copy is finished by the next reconcile", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1", {}, { a: "1" });
    await world.settle();
    // As the crash left it: made and linked, neither filled nor published.
    const copy = release("github", "v1");
    if (!copy) throw new Error("not copied");
    Object.assign(copy, { draft: true, assets: [] });
    const link = await world.store.findLink(
      syncId,
      "release",
      "github",
      String(copy.id),
    );
    if (!link) throw new Error("not linked");
    await world.store.saveLink({
      ...link,
      synced: { ...link.synced, staged: true },
    });
    await world.store.deleteLink(
      syncId,
      "release_asset",
      "ghost",
      String(release("ghost", "v1")?.assets[0]?.id),
    );
    await reconcile();
    expect(copy.draft).toBe(false);
    expect(view("github")).toEqual(view("ghost"));
  });

  test("a repository with immutable releases gets the files", async () => {
    world.github.settings.immutable = true;
    syncId = await world.pair();
    await publish("ghost", "v1", {}, { a: "1" });
    await world.settle();
    expect(view("github")[0]?.assets).toEqual(["a: 1"]);
    expect(latest()).toEqual(["v1", "v1"]);
  });

  test("files whose names differ only in punctuation are both copied", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1", {}, { "app_1.sha256": "aaa" });
    await world.settle();
    await upload("ghost", "v1", "app-1.sha256", "bbb");
    await reconcile();
    expect(view("github")).toEqual(view("ghost"));
  });

  test("taking the latest back to a draft leaves the other side's mark, until a newer release", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1");
    await publish("ghost", "v2");
    await world.settle();
    await edit("ghost", "v2", { draft: true });
    await world.settle();
    await reconcile();
    expect(latest()).toEqual(["v1", "v2"]);
    await publish("ghost", "v3");
    await world.settle();
    expect(latest()).toEqual(["v3", "v3"]);
  });

  test("deleting a release leaves a counterpart taken back to a draft", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1");
    await world.settle();
    await edit("github", "v1", { draft: true });
    await remove("ghost", "v1");
    await world.settle();
    expect(release("github", "v1")?.draft).toBe(true);
  });

  test("a host that will not list its releases does not stop issues", async () => {
    syncId = await world.pair();
    world.github.settings.refuseReleases = true;
    await as("ghost").request("POST", `/repos/${REPO.ghost}/issues`, {
      title: "Missed",
    });
    world.ghost.takeDeliveries();
    await reconcile();
    expect(world.github.repo(REPO.github).items.size).toBe(1);
    expect(await problems()).toContain("Releases not reconciled");
  });

  for (const status of [408, 502] as const)
    test(`a copy waits as a draft while uploads answer ${status}, then is published whole`, async () => {
      world.github.settings.immutable = true;
      world.github.settings.failUploads = status;
      syncId = await world.pair();
      await publish("ghost", "v1", {}, { a: "1" });
      await world.settle();
      expect(release("github", "v1")?.draft).toBe(true);
      world.github.settings.failUploads = null;
      await reconcile();
      expect(release("github", "v1")?.draft).toBe(false);
      expect(view("github")).toEqual(view("ghost"));
    });

  test("a draft left by a crash before it was linked is used again, with the text as it is now", async () => {
    syncId = await world.pair();
    world.github.settings.failUploads = 502;
    await publish("ghost", "v1", { body: "Old" }, { a: "1" });
    await world.settle();
    const left = release("github", "v1");
    await world.store.deleteLink(syncId, "release", "github", String(left?.id));
    world.github.settings.failUploads = null;
    await edit("ghost", "v1", { body: "New" });
    await world.settle();
    expect(releases("github")).toHaveLength(1);
    expect(release("github", "v1")).toMatchObject({
      id: left?.id,
      draft: false,
      body: "New",
    });
    expect(view("github")).toEqual(view("ghost"));
  });

  test("deleting a release in the middle of its move deletes the old copy too", async () => {
    syncId = await world.pair();
    await publish("github", "v1", {}, { a: "1" });
    await world.settle();
    world.github.tag(REPO.github, "v2", main);
    world.ghost.settings.refusePublishing = true;
    await edit("github", "v1", { tag_name: "v2" });
    await world.settle();
    expect(releases("ghost")).toHaveLength(2);
    await remove("github", "v2");
    await world.settle();
    await reconcile();
    expect(releases("ghost")).toEqual([]);
    expect(releases("github")).toEqual([]);
    expect(await world.store.countLinks(syncId)).toEqual({});
  });

  for (const side of ["ghost", "github"] as const)
    test(`an older release chosen as the latest on ${side} carries over while the last one is a draft there`, async () => {
      syncId = await world.pair();
      for (const tag of ["v1", "v2", "v3"]) await publish("ghost", tag);
      await world.settle();
      await edit(side, "v3", { draft: true });
      await edit(side, "v1", { make_latest: "true" });
      await world.settle();
      expect(latest()).toEqual(["v1", "v1"]);
    });
});
