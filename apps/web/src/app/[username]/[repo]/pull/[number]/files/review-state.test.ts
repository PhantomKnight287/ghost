import { describe, expect, test } from "bun:test";

import {
  byPath,
  createViewedQueue,
  isFilterShortcut,
  isTypingTarget,
  nextViewedState,
  readDiffStyle,
  selectionOf,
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

describe("createViewedQueue", () => {
  const deferred = () => {
    let settle!: (failed: boolean) => void;
    const promise = new Promise<boolean>((resolve) => (settle = resolve));
    return { promise, settle };
  };

  test("sends a file's toggles one after another", async () => {
    const send = createViewedQueue(new Map([["a.ts", "UNVIEWED"]]));
    const first = deferred();
    const sent: string[] = [];
    const one = send("a.ts", "VIEWED", () => {
      sent.push("mark");
      return first.promise;
    });
    const two = send("a.ts", "UNVIEWED", async () => {
      sent.push("unmark");
      return false;
    });
    await Promise.resolve();
    expect(sent).toEqual(["mark"]);

    first.settle(false);
    await Promise.all([one, two]);
    expect(sent).toEqual(["mark", "unmark"]);
  });

  test("puts back the confirmed state when two pending toggles both fail", async () => {
    const send = createViewedQueue(new Map([["a.ts", "UNVIEWED"]]));
    const one = send("a.ts", "VIEWED", async () => true);
    const two = send("a.ts", "UNVIEWED", async () => true);

    expect(await one).toEqual({ failed: true, restore: undefined });
    expect(await two).toEqual({ failed: true, restore: "UNVIEWED" });
  });

  test("puts back what an earlier toggle confirmed", async () => {
    const send = createViewedQueue(new Map([["a.ts", "UNVIEWED"]]));
    send("a.ts", "VIEWED", async () => false);

    expect(await send("a.ts", "UNVIEWED", async () => true)).toEqual({
      failed: true,
      restore: "VIEWED",
    });
  });

  test("counts files apart, whatever their names", async () => {
    const send = createViewedQueue(
      new Map([
        ["__proto__", "UNVIEWED"],
        ["b.ts", "UNVIEWED"],
      ]),
    );
    send("b.ts", "VIEWED", () => new Promise(() => {}));

    expect(await send("__proto__", "VIEWED", async () => true)).toEqual({
      failed: true,
      restore: "UNVIEWED",
    });
  });
});

describe("isFilterShortcut", () => {
  const key = (key: string, modifier?: "metaKey" | "ctrlKey" | "altKey") => ({
    key,
    metaKey: modifier === "metaKey",
    ctrlKey: modifier === "ctrlKey",
    altKey: modifier === "altKey",
  });

  test("is T on its own, either case", () => {
    expect(isFilterShortcut(key("t"))).toBe(true);
    expect(isFilterShortcut(key("T"))).toBe(true);
  });

  test("leaves other keys and browser shortcuts alone", () => {
    expect(isFilterShortcut(key("y"))).toBe(false);
    expect(isFilterShortcut(key("t", "metaKey"))).toBe(false);
    expect(isFilterShortcut(key("t", "ctrlKey"))).toBe(false);
    expect(isFilterShortcut(key("t", "altKey"))).toBe(false);
  });
});

describe("isTypingTarget", () => {
  test("is typing in a field or an editable element", () => {
    expect(isTypingTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTypingTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(
      true,
    );
  });

  test("is not typing anywhere else", () => {
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("selectionOf", () => {
  test("selects nothing while no form is open", () => {
    expect(selectionOf(null)).toEqual({});
  });

  test("selects the one line a form is on", () => {
    expect(selectionOf({ path: "a.ts", side: "additions", line: 4 })).toEqual({
      "a.ts": { start: 4, side: "additions", end: 4, endSide: "additions" },
    });
  });

  test("selects a range from its first line", () => {
    expect(
      selectionOf({
        path: "a.ts",
        side: "additions",
        line: 9,
        startSide: "deletions",
        startLine: 7,
      }),
    ).toEqual({
      "a.ts": { start: 7, side: "deletions", end: 9, endSide: "additions" },
    });
  });
});

describe("byPath", () => {
  test("keeps a file named after an object property as an ordinary key", () => {
    const folded = byPath<boolean>();
    expect(folded.__proto__).toBeUndefined();
    folded.__proto__ = false;
    expect(folded.__proto__).toBe(false);
    expect(Object.keys(folded)).toEqual(["__proto__"]);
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
  const a = { top: 90 };
  const b = { top: 10 };
  const elements = new Map([
    ["a.ts", a],
    ["b.ts", b],
  ]);
  const topOf = (element: { top: number }) => element.top;

  test("keeps the current file while none is in the band", () => {
    expect(
      topmostFile(new Set<{ top: number }>(), elements, topOf),
    ).toBeUndefined();
  });

  test("picks the file highest on the page", () => {
    expect(topmostFile(new Set([a, b]), elements, topOf)).toBe("b.ts");
  });

  test("picks the file left in the band once another leaves it", () => {
    expect(topmostFile(new Set([a]), elements, topOf)).toBe("a.ts");
  });

  test("ignores an element it does not know", () => {
    expect(topmostFile(new Set([{ top: 0 }]), elements, topOf)).toBeUndefined();
  });
});
