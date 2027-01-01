import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  jest,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ComponentProps } from "react";

// A copy: the module itself is changed in place by the mock.
const real = { ...(await import("next/link")) };
// What it asks of Next is the whole of its job, so the prop is written where a test can read it.
mock.module("next/link", () => ({
  default: ({
    prefetch,
    href,
    ...props
  }: ComponentProps<"a"> & { prefetch?: boolean | null }) => (
    <a data-prefetch={String(prefetch)} href={href} {...props} />
  ),
}));
const { Link } = await import("./link");

describe("Link", () => {
  let ui: typeof import("@testing-library/react");

  beforeAll(async () => {
    GlobalRegistrator.register();
    ui = await import("@testing-library/react/pure");
    jest.useFakeTimers();
  });
  afterEach(() => ui.cleanup());
  afterAll(() => {
    jest.useRealTimers();
    GlobalRegistrator.unregister();
    mock.module("next/link", () => real);
  });

  const show = (props: Partial<ComponentProps<typeof Link>> = {}) => {
    const link = ui
      .render(
        <Link href="/a" {...props}>
          a
        </Link>,
      )
      .getByRole("link");
    return {
      link,
      prefetch: () => link.getAttribute("data-prefetch"),
      wait: (ms: number) => ui.act(() => void jest.advanceTimersByTime(ms)),
    };
  };

  test("asks for nothing by being in view", () => {
    expect(show().prefetch()).toBe("false");
  });

  test("loads ahead once the pointer rests on it", () => {
    const { link, prefetch, wait } = show();
    ui.fireEvent.mouseEnter(link);
    wait(40);
    expect(prefetch()).toBe("false");
    wait(60);
    expect(prefetch()).toBe("null");
  });

  test("does not for a pointer passing over", () => {
    const { link, prefetch, wait } = show();
    ui.fireEvent.mouseEnter(link);
    wait(40);
    ui.fireEvent.mouseLeave(link);
    wait(500);
    expect(prefetch()).toBe("false");
  });

  test("loads ahead at once when touched", () => {
    const { link, prefetch } = show();
    ui.fireEvent.touchStart(link);
    expect(prefetch()).toBe("null");
  });

  test("keeps the handlers it is given, and a prefetch asked for outright", () => {
    const onMouseEnter = mock(() => {});
    const { link, prefetch } = show({ onMouseEnter, prefetch: true });
    ui.fireEvent.mouseEnter(link);
    expect(onMouseEnter).toHaveBeenCalledTimes(1);
    expect(prefetch()).toBe("true");
  });
});
