import { describe, expect, it } from "bun:test";

import { onActionFailure } from "./action-failure";

describe("onActionFailure", () => {
  it("shows the API's message and then refreshes the page", () => {
    const calls: string[] = [];
    onActionFailure(
      "Could not merge.",
      (message) => calls.push(`toast:${message}`),
      () => calls.push("refresh"),
    )({ error: { serverError: "A stacked request changed." } });
    expect(calls).toEqual(["toast:A stacked request changed.", "refresh"]);
  });

  it("falls back to its own message when the API gave none", () => {
    const calls: string[] = [];
    onActionFailure(
      "Could not merge.",
      (message) => calls.push(message),
      () => calls.push("refresh"),
    )({ error: {} });
    expect(calls).toEqual(["Could not merge.", "refresh"]);
  });
});
