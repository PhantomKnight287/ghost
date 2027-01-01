import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense, use, useState } from "react";

import { toggleLabel } from "@/lib/thread-search";

const push = mock<(href: string) => void>();
const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ push, replace() {} }),
}));

const labels = [
  { name: "bug", color: "d73a4a" },
  { name: "help wanted", color: "008672" },
];

describe("searching a list", () => {
  let ui: typeof import("@testing-library/react/pure");
  let useThreadQuery: typeof import("./thread-query").useThreadQuery;
  let ThreadQueryProvider: typeof import("./thread-query").ThreadQueryProvider;
  let ThreadSearchBox: typeof import("./thread-search-box").ThreadSearchBox;

  // The DOM is there for these tests alone: the other files render to a string, as the server does.
  beforeAll(async () => {
    GlobalRegistrator.register();
    ui = await import("@testing-library/react/pure");
    ({ useThreadQuery, ThreadQueryProvider } = await import("./thread-query"));
    ({ ThreadSearchBox } = await import("./thread-search-box"));
  });
  afterEach(() => {
    ui.cleanup();
    push.mockReset();
  });
  afterAll(() => GlobalRegistrator.unregister());

  const box = (query = "is:issue state:open") => {
    const tree = (shown: string) => (
      <QueryClientProvider client={new QueryClient()}>
        <ThreadQueryProvider
          username="ada"
          repo="tools"
          kind="issues"
          query={shown}
        >
          <ThreadSearchBox labels={labels} />
        </ThreadQueryProvider>
      </QueryClientProvider>
    );
    const view = ui.render(tree(query));
    const input = view.getByRole("combobox") as HTMLInputElement;
    return {
      ...view,
      input,
      show: (next: string) => view.rerender(tree(next)),
      type: (value: string) =>
        ui.fireEvent.change(input, { target: { value } }),
      press: (key: string) => ui.fireEvent.keyDown(input, { key }),
      submit: () => ui.fireEvent.submit(input.form!),
      options: () =>
        view.queryAllByRole("option").map((option) => option.textContent),
    };
  };

  test("finishes a half-typed value on Enter, and quotes it", () => {
    const { input, type, press, options } = box();
    type("is:issue label:hel");
    expect(options()).toEqual(["help wanted"]);
    press("Enter");
    expect(input.value).toBe('is:issue label:"help wanted" ');
    expect(push).not.toHaveBeenCalled();
  });

  test("runs the query on submit, from the first page", () => {
    const { type, submit } = box();
    type("is:issue label:bug");
    submit();
    expect(push.mock.calls[0]?.[0]).toBe(
      "/ada/tools/issues?q=is%3Aissue+label%3Abug",
    );
  });

  test("moves through the suggestions and around their ends", () => {
    const { type, press, getAllByRole } = box();
    type("is:issue label:");
    const selected = () =>
      getAllByRole("option").findIndex(
        (option) => option.getAttribute("aria-selected") === "true",
      );
    expect(selected()).toBe(-1);
    press("ArrowUp");
    expect(selected()).toBe(1);
    press("ArrowDown");
    expect(selected()).toBe(0);
  });

  test("leaves Enter to the form when nothing is being completed", () => {
    const { type, press, input } = box();
    type("is:issue crash");
    press("Enter");
    expect(input.value).toBe("is:issue crash");
  });

  test("closes the suggestions on Escape", () => {
    const { type, press, options } = box();
    type("is:issue label:");
    expect(options()).toHaveLength(2);
    press("Escape");
    expect(options()).toEqual([]);
  });

  test("follows a query changed elsewhere, and offers to clear it", () => {
    const { input, show, queryByLabelText } = box();
    expect(queryByLabelText("Clear the search")).toBeNull();
    show("is:issue label:bug");
    expect(input.value).toBe("is:issue label:bug");
    ui.fireEvent.click(queryByLabelText("Clear the search")!);
    expect(push.mock.calls[0]?.[0]).toBe("/ada/tools/issues");
  });

  describe("before the list has come back", () => {
    const neverArrives = new Promise<void>(() => {});
    /** Like the router: the navigation is a transition that stays pending while the new page loads. */
    function Page() {
      const [href, setHref] = useState<string>();
      push.mockImplementation(setHref);
      if (href) use(neverArrives);
      return (
        <QueryClientProvider client={new QueryClient()}>
          <ThreadQueryProvider
            username="ada"
            repo="tools"
            kind="issues"
            query="is:issue"
          >
            <ThreadSearchBox labels={labels} />
            <LabelButtons />
          </ThreadQueryProvider>
        </QueryClientProvider>
      );
    }
    function LabelButtons() {
      const { query, show } = useThreadQuery();
      return labels.map(({ name }) => (
        <button key={name} onClick={() => show(toggleLabel(query, name))}>
          {name}
        </button>
      ));
    }
    const open = () => {
      const view = ui.render(
        <Suspense>
          <Page />
        </Suspense>,
      );
      return {
        input: view.getByRole("combobox") as HTMLInputElement,
        pick: (name: string) =>
          ui.act(
            async () =>
              void ui.fireEvent.click(view.getByRole("button", { name })),
          ),
      };
    };
    const shown = () => push.mock.calls.map(([href]) => href);

    test("builds a second label on the first", async () => {
      const { pick } = open();
      await pick("bug");
      await pick("help wanted");
      expect(shown()).toEqual([
        "/ada/tools/issues?q=is%3Aissue+label%3Abug",
        "/ada/tools/issues?q=is%3Aissue+label%3Abug+label%3A%22help+wanted%22",
      ]);
    });

    test("searches from the box with the label just picked", async () => {
      const { pick, input } = open();
      await pick("bug");
      expect(input.value).toBe("is:issue label:bug");
      await ui.act(async () => void ui.fireEvent.submit(input.form!));
      expect(shown().at(-1)).toBe("/ada/tools/issues?q=is%3Aissue+label%3Abug");
    });
  });
});
