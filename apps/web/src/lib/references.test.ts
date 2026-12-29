import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";

import { apiClient } from "@/lib/api/client";
import { referencedThread, referenceUrl } from "./references";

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
