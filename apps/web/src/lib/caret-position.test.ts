import { describe, expect, test } from "bun:test";

import { placeList } from "./caret-position";

const view = { width: 800, height: 600 };
const list = { width: 300, height: 200 };

describe("placeList", () => {
  test("opens just below the line", () => {
    expect(placeList({ top: 100, bottom: 120, left: 50 }, list, view)).toEqual({
      top: 124,
      left: 50,
    });
  });

  test("opens above the line when there is no room below", () => {
    expect(placeList({ top: 500, bottom: 520, left: 50 }, list, view)).toEqual({
      top: 296,
      left: 50,
    });
  });

  test("stays inside the window when neither side has room", () => {
    const tall = { width: 300, height: 400 };
    expect(placeList({ top: 300, bottom: 320, left: 50 }, tall, view).top).toBe(
      192,
    );
    expect(
      placeList(
        { top: 300, bottom: 320, left: 50 },
        { width: 300, height: 700 },
        view,
      ).top,
    ).toBe(8);
  });

  test("shifts left at the right edge, but never past the left one", () => {
    const at = { top: 100, bottom: 120, left: 780 };
    expect(placeList(at, list, view).left).toBe(492);
    expect(placeList(at, { width: 900, height: 200 }, view).left).toBe(8);
  });
});
