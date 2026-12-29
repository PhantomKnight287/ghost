import { describe, expect, test } from "bun:test";

import { placeList } from "./caret-position";

const area = { top: 0, left: 0, width: 800, height: 600 };
const list = { width: 300, height: 200 };
const line = (top: number, left = 50) => ({ top, bottom: top + 20, left });

describe("placeList", () => {
  test("opens just below the line", () => {
    expect(placeList(line(100), list, area)).toMatchObject({
      top: 124,
      left: 50,
    });
  });

  test("opens above the line when there is no room below", () => {
    expect(placeList(line(500), list, area).top).toBe(296);
  });

  test("stays inside when neither side has room, and scrolls when nothing would do", () => {
    expect(placeList(line(300), { width: 300, height: 400 }, area).top).toBe(
      192,
    );
    expect(
      placeList(line(300), { width: 300, height: 700 }, area),
    ).toMatchObject({ top: 8, maxHeight: 584 });
  });

  test("shifts left at the right edge, but never past the left one", () => {
    expect(placeList(line(100, 780), list, area).left).toBe(492);
    expect(
      placeList(line(100, 780), { width: 900, height: 200 }, area).left,
    ).toBe(8);
  });

  test("keeps clear of an on-screen keyboard, and of what is scrolled out above it", () => {
    const seen = { ...area, top: 100, height: 300 };
    expect(placeList(line(350), list, seen).top).toBe(146);
    expect(
      placeList(line(150), { width: 300, height: 290 }, seen),
    ).toMatchObject({ top: 108, maxHeight: 284 });
  });
});
