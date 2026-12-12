import { describe, expect, test } from "bun:test";

import {
  createToggleTickets,
  nextViewedState,
  readDiffStyle,
  topmostFile,
  viewedToggleFailed,
} from "./review-state";

describe("nextViewedState", () => {
  test("flips a viewed file to unviewed", () => {
    expect(nextViewedState("VIEWED")).toBe("UNVIEWED");
  });

  test("marks an unviewed or dismissed file as viewed", () => {
    expect(nextViewedState("UNVIEWED")).toBe("VIEWED");
    expect(nextViewedState("DISMISSED")).toBe("VIEWED");
  });
});

describe("viewedToggleFailed", () => {
  test("succeeds on a clean result", async () => {
    expect(await viewedToggleFailed(Promise.resolve({}))).toBe(false);
    expect(await viewedToggleFailed(Promise.resolve(undefined))).toBe(false);
  });

  test("fails on a server error", async () => {
    expect(
      await viewedToggleFailed(Promise.resolve({ serverError: "nope" })),
    ).toBe(true);
  });

  test("fails on validation errors", async () => {
    expect(
      await viewedToggleFailed(
        Promise.resolve({ validationErrors: { path: ["bad"] } }),
      ),
    ).toBe(true);
  });

  test("fails when the request throws", async () => {
    expect(await viewedToggleFailed(Promise.reject(new Error("offline")))).toBe(
      true,
    );
  });
});

describe("createToggleTickets", () => {
  test("only the latest toggle of a file is the latest", () => {
    const tickets = createToggleTickets();
    const first = tickets.start("a.ts");
    const second = tickets.start("a.ts");

    expect(tickets.isLatest("a.ts", first)).toBe(false);
    expect(tickets.isLatest("a.ts", second)).toBe(true);
  });

  test("files are counted apart", () => {
    const tickets = createToggleTickets();
    const a = tickets.start("a.ts");
    tickets.start("b.ts");

    expect(tickets.isLatest("a.ts", a)).toBe(true);
  });
});

describe("readDiffStyle", () => {
  test("is unified only when stored as such", () => {
    expect(readDiffStyle("unified")).toBe("unified");
    expect(readDiffStyle("split")).toBe("split");
    expect(readDiffStyle("junk")).toBe("split");
    expect(readDiffStyle(null)).toBe("split");
  });
});

describe("topmostFile", () => {
  const a = {};
  const b = {};
  const elements = new Map<string, unknown>([
    ["a.ts", a],
    ["b.ts", b],
  ]);
  const entry = (target: unknown, top: number, isIntersecting = true) => ({
    target,
    isIntersecting,
    boundingClientRect: { top },
  });

  test("keeps the current file while none is in the band", () => {
    expect(topmostFile([], elements)).toBeUndefined();
    expect(topmostFile([entry(a, 0, false)], elements)).toBeUndefined();
  });

  test("picks the file highest on the page", () => {
    expect(topmostFile([entry(b, 10), entry(a, 90)], elements)).toBe("b.ts");
    expect(topmostFile([entry(a, 90), entry(b, 10)], elements)).toBe("b.ts");
  });

  test("ignores files outside the band", () => {
    expect(topmostFile([entry(a, 0, false), entry(b, 50)], elements)).toBe(
      "b.ts",
    );
  });

  test("is null for an element it does not know", () => {
    expect(topmostFile([entry({}, 0)], elements)).toBeNull();
  });
});
