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

  test("a different file of the same name on each side is left alone", async () => {
    syncId = await world.pair();
    await publish("ghost", "v1");
    await world.settle();
    await upload("ghost", "v1", "a", "one");
    await upload("github", "v1", "a", "other");
    await reconcile();
    expect(view("ghost")[0]?.assets).toEqual(["a: one"]);
    expect(view("github")[0]?.assets).toEqual(["a: other"]);
  });
});
