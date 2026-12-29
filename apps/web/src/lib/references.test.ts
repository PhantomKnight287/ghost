import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";

import { apiClient } from "@/lib/api/client";
import { referenceBatches, referencedThread, referenceUrl } from "./references";

const get = spyOn(apiClient, "GET");
afterEach(() => {
  get.mockReset();
});
afterAll(() => {
  get.mockRestore();
});

/** Answers with a thread for each reference but those to `me/hidden`, and collects what each request asked for. */
function answering() {
  const requests: string[][] = [];
  get.mockImplementation((async (
    _path: string,
    { params }: { params: { query: { references: string } } },
  ) => {
    const asked = params.query.references.split(",");
    requests.push(asked);
    return {
      data: {
        threads: asked
          .filter((reference) => !reference.startsWith("me/hidden"))
          .map((reference) => ({
            reference,
            title: `Title of ${reference}`,
            state: "open",
          })),
      },
    };
  }) as never);
  return requests;
}

describe("referencedThread", () => {
  test("asks for everything on a page in one request, each reference once, and answers null for one it is not told about", async () => {
    const requests = answering();
    const threads = await Promise.all(
      ["me/app#1", "me/hidden#2", "me/app#1"].map(referencedThread),
    );
    expect(requests).toEqual([["me/app#1", "me/hidden#2"]]);
    expect(threads.map((thread) => thread?.title)).toEqual([
      "Title of me/app#1",
      undefined,
      "Title of me/app#1",
    ]);
  });

  test("splits more than the API takes at once", async () => {
    const requests = answering();
    await Promise.all(
      Array.from({ length: 51 }, (_, n) => referencedThread(`me/app#${n + 1}`)),
    );
    expect(requests.map((asked) => asked.length)).toEqual([50, 1]);
  });

  test("fails when the request does, and asks again next time", async () => {
    get.mockImplementation((async () => ({
      error: { message: "no" },
    })) as never);
    await expect(referencedThread("me/app#1")).rejects.toThrow("no");
    answering();
    expect(await referencedThread("me/app#1")).toMatchObject({ state: "open" });
  });
});

describe("referenceBatches", () => {
  const repository = { username: "me", repo: "app" };

  test("collects what every text mentions once, in full, but not what code or links hold", () => {
    expect(
      referenceBatches(
        ["#1 and them/lib#2 @bob", null, "`#3` [#4](https://x.io) me/app#1"],
        repository,
      ),
    ).toEqual([["me/app#1", "them/lib#2"]]);
    expect(referenceBatches(["nothing", undefined], repository)).toEqual([]);
  });

  test("splits what the API would refuse at once, and drops what it would refuse at all", () => {
    const text = Array.from({ length: 51 }, (_, n) => `#${n + 1}`).join(" ");
    const batches = referenceBatches(
      [text, `${"a".repeat(200)}/app#1`],
      repository,
    );
    expect(batches.map((batch) => batch.length)).toEqual([50, 1]);
  });
});

describe("referenceUrl", () => {
  test("takes one whole reference that names its repository, and nothing the API would refuse", () => {
    expect(referenceUrl("me/app#1")).toBe("/me/app/issues/1");
    for (const other of [
      "#1",
      "me/app#1 me/app#2",
      "see me/app#1",
      "me/app#99999999999",
      `${"a".repeat(200)}/app#1`,
      "@bob",
    ])
      expect(referenceUrl(other)).toBeNull();
  });
});
