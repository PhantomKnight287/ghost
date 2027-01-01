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

const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ push() {}, replace() {} }),
}));

describe("HeaderSearch", () => {
  let ui: typeof import("@testing-library/react");
  let HeaderSearch: typeof import("./header-search").HeaderSearch;

  beforeAll(async () => {
    GlobalRegistrator.register();
    ui = await import("@testing-library/react/pure");
    ({ HeaderSearch } = await import("./header-search"));
  });
  afterEach(() => ui.cleanup());
  afterAll(() => GlobalRegistrator.unregister());

  const press = (init: object, at: (input: HTMLElement) => HTMLElement) => {
    const view = ui.render(
      <QueryClientProvider client={new QueryClient()}>
        <HeaderSearch />
        <input aria-label="field" />
      </QueryClientProvider>,
    );
    const button = view.getByLabelText("Search");
    ui.fireEvent.keyDown(at(view.getByLabelText("field")), {
      key: "/",
      ...init,
    });
    return button.getAttribute("aria-expanded");
  };

  test("opens on a slash, whichever keys the layout has it on", () => {
    expect(press({ code: "Slash" }, () => document.body)).toBe("true");
    ui.cleanup();
    expect(press({ code: "Digit7", shiftKey: true }, () => document.body)).toBe(
      "true",
    );
  });

  test("leaves a slash typed into a field alone", () => {
    expect(press({ code: "Slash" }, (input) => input)).toBe("false");
  });
});
