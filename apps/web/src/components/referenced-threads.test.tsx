import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { textOf } from "@/lib/__fixtures__/text-of";
import * as server from "@/lib/api/server";
import { Markdown } from "./markdown";
import { ReferencedThreads } from "./referenced-threads";

const REPOSITORY = { username: "me", repo: "app" };
const GET = mock();
const client = spyOn(server, "createServerClient").mockImplementation(
  async () => ({ GET }) as never,
);
afterEach(() => GET.mockReset());
afterAll(() => client.mockRestore());

/** The text as the server first sends it. */
async function firstPaint(text: string) {
  const page = await ReferencedThreads({
    repository: REPOSITORY,
    texts: [text],
    children: <Markdown repository={REPOSITORY}>{text}</Markdown>,
  });
  return textOf(
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        {page}
      </QueryClientProvider>,
    ),
  );
}

test("the first paint has the titles the reader may see, asked for in one request", async () => {
  GET.mockResolvedValue({
    data: {
      threads: [
        {
          reference: "me/app#1",
          title: "Crash",
          state: "open",
          isDraft: false,
          isPullRequest: false,
        },
      ],
    },
  });
  expect(await firstPaint("#1 and them/secret#2")).toBe(
    "Crash #1 and them/secret#2",
  );
  expect(GET).toHaveBeenCalledTimes(1);
  expect(GET.mock.calls[0][1]).toEqual({
    params: { query: { references: "me/app#1,them/secret#2" } },
  });
});

test("a lookup that fails leaves the page as it was typed", async () => {
  GET.mockRejectedValue(new Error("rate limited"));
  expect(await firstPaint("see #1")).toBe("see #1");
});

test("a page that mentions hundreds asks for the first 200 only", async () => {
  GET.mockResolvedValue({ data: { threads: [] } });
  await firstPaint(
    Array.from({ length: 251 }, (_, n) => `#${n + 1}`).join(" "),
  );
  expect(GET).toHaveBeenCalledTimes(4);
  expect(GET.mock.calls[3][1].params.query.references).toEndWith("me/app#200");
});

test("a page is the same tree with and without references, so a refresh between the two keeps what is being typed", async () => {
  GET.mockResolvedValue({ data: { threads: [] } });
  const [bare, mentioning] = await Promise.all(
    ["plain", "#1"].map((text) =>
      ReferencedThreads({
        repository: REPOSITORY,
        texts: [text],
        children: text,
      }),
    ),
  );
  expect((bare as ReactElement).type).toBe((mentioning as ReactElement).type);
});

test("a page that mentions nothing asks for nothing", async () => {
  expect(await firstPaint("plain")).toBe("plain");
  expect(GET).not.toHaveBeenCalled();
});
