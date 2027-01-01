import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { notFound } from "next/navigation";

import { RateLimitedError } from "@/lib/api/rate-limited";

describe("SectionBoundary", () => {
  let ui: typeof import("@testing-library/react");
  let SectionBoundary: typeof import("./section-boundary").SectionBoundary;
  let logged: ReturnType<typeof spyOn>;

  beforeAll(async () => {
    GlobalRegistrator.register();
    ui = await import("@testing-library/react/pure");
    ({ SectionBoundary } = await import("./section-boundary"));
    // React reports every error a boundary catches.
    logged = spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => ui.cleanup());
  afterAll(() => {
    logged.mockRestore();
    GlobalRegistrator.unregister();
  });

  const beside = (fail: () => never) => {
    function Section() {
      return fail();
    }
    return ui.render(
      <>
        <p>The rest of the page</p>
        <SectionBoundary name="the contributors">
          <Section />
        </SectionBoundary>
      </>,
    );
  };

  test("says how long to wait after a refusal, and leaves the rest standing", () => {
    const view = beside(() => {
      throw new RateLimitedError(42);
    });
    expect(view.getByText("The rest of the page")).toBeTruthy();
    expect(view.getByRole("status").textContent).toBe(
      "Could not load the contributors. Too many requests, try again in 42 seconds.",
    );
    expect(view.queryByRole("button")).toBeNull();
  });

  test("offers another try after any other failure", () => {
    const view = beside(() => {
      throw new Error("boom");
    });
    expect(view.getByRole("button").textContent).toBe("Try again");
  });

  test("lets a page that does not exist stay a 404", () => {
    expect(() => beside(() => notFound())).toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });
});
