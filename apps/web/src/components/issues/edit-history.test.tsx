import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

// a server action module, which only the framework can load
mock.module("@/components/issues/actions", () => ({
  deleteRevision: async () => ({}),
}));
const { EditHistory } = await import("./edit-history");

const render = (lastEdit: Parameters<typeof EditHistory>[0]["lastEdit"]) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <EditHistory
        username="ada"
        repo="bell"
        targetType="issue"
        targetId="issue_1"
        lastEdit={lastEdit}
      />
    </QueryClientProvider>,
  );

describe("EditHistory", () => {
  test("marks edited text", () => {
    expect(
      render({
        editedAt: "2026-01-01T00:00:00.000Z",
        editorUsername: "ada",
        editorName: null,
      }),
    ).toContain("edited");
  });

  test("shows nothing on text never edited", () => {
    expect(render(null)).toBe("");
  });
});
