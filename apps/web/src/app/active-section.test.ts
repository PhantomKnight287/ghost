import { describe, expect, test } from "bun:test";

import { activeSection } from "./active-section";

const sections = [
  { id: "start", top: 120 },
  { id: "github", top: 600 },
  { id: "tools", top: 1100 },
];

describe("activeSection", () => {
  test("is null above the first section", () => {
    expect(activeSection(sections, 100, false)).toBeNull();
  });

  test("is the last section whose top has passed the line", () => {
    expect(activeSection(sections, 120, false)).toBe("start");
    expect(activeSection(sections, 700, false)).toBe("github");
    expect(activeSection(sections, 5000, false)).toBe("tools");
  });

  test("is the last section at the bottom of the page, even before it reaches the line", () => {
    expect(activeSection(sections, 700, true)).toBe("tools");
  });

  test("is null without sections, even at the bottom", () => {
    expect(activeSection([], 700, true)).toBeNull();
  });
});
