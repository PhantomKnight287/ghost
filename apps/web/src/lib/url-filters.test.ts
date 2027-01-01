import { describe, expect, test } from "bun:test";

import { filterHref, oneOf, repositoryFilters } from "./url-filters";

describe("filterHref", () => {
  const at = (query: string) => new URLSearchParams(query);

  test("sets a filter beside the others, and goes back to the first page", () => {
    expect(
      filterHref("/ada", at("tab=repositories&q=x&cursor=c&prev=a&prev=b"), {
        language: "C++",
      }),
    ).toBe("/ada?tab=repositories&q=x&language=C%2B%2B");
  });

  test("drops what is cleared, and the question mark with the last of them", () => {
    expect(filterHref("/ada", at("type=fork&sort=name"), { type: null })).toBe(
      "/ada?sort=name",
    );
    expect(filterHref("/ada", at("type=fork"), { type: null })).toBe("/ada");
  });
});

test("oneOf forgets a value the API would refuse", () => {
  expect(oneOf("fork", ["source", "fork"])).toBe("fork");
  expect(oneOf("archived", ["source", "fork"])).toBeUndefined();
  expect(oneOf(["fork", "source"], ["source", "fork"])).toBe("fork");
});

test("repositoryFilters reads a listing's filters, and nothing else", () => {
  expect(
    repositoryFilters(
      {
        q: "x",
        language: " Go ",
        visibility: "secret",
        sort: "stars",
        type: "repositories",
      },
      true,
    ),
  ).toEqual({
    language: "Go",
    visibility: undefined,
    sort: "stars",
    direction: undefined,
  });
});

test("a visibility is only for those signed in", () => {
  const query = { visibility: "private" };
  expect(repositoryFilters(query, true).visibility).toBe("private");
  expect(repositoryFilters(query, false).visibility).toBeUndefined();
});
