import { afterEach, describe, expect, mock, test } from "bun:test";

import { readTextBlob } from "./text-blob";

const realFetch = globalThis.fetch;
const answer = (response: Response | Error) => {
  const fetched = mock<
    (...args: Parameters<typeof fetch>) => Promise<Response>
  >(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response),
  );
  globalThis.fetch = fetched as unknown as typeof fetch;
  return fetched;
};

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("readTextBlob", () => {
  test("reads a text file at the ref", async () => {
    const fetched = answer(
      Response.json({ encoding: "utf-8", content: "one\ntwo\n" }),
    );

    expect(await readTextBlob("https://api/blob", "a b.ts", "abc")).toBe(
      "one\ntwo\n",
    );
    expect(String(fetched.mock.calls[0]?.[0])).toBe(
      "https://api/blob?path=a+b.ts&ref=abc",
    );
  });

  test("is null for a binary or oversized file", async () => {
    answer(Response.json({ encoding: "base64", content: "AAEC" }));
    expect(await readTextBlob("https://api/blob", "a.bin", "abc")).toBeNull();

    answer(Response.json({ encoding: "utf-8", content: null }));
    expect(await readTextBlob("https://api/blob", "big.ts", "abc")).toBeNull();
  });

  test("is null when the file cannot be read", async () => {
    answer(new Response(null, { status: 404 }));
    expect(await readTextBlob("https://api/blob", "a.ts", "abc")).toBeNull();

    answer(new Error("offline"));
    expect(await readTextBlob("https://api/blob", "a.ts", "abc")).toBeNull();

    answer(new Response('{"encoding":"utf-8","con', { status: 200 }));
    expect(await readTextBlob("https://api/blob", "a.ts", "abc")).toBeNull();
  });
});
