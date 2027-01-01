import { describe, expect, test } from "bun:test";
import { parseIssueSearch } from "@ghost/issue-search";

import {
  choose,
  chosen,
  ignoredFilters,
  suggest,
  threadFilters,
  threadListHref,
  toggleLabel,
  wordAt,
} from "./thread-search";

const repository = { username: "ada", repo: "tools" };
const nothing = { labels: [], people: [] };
const texts = (suggestions: { text: string }[]) =>
  suggestions.map(({ text }) => text);

describe("threadListHref", () => {
  test("leaves the default query out of the URL", () => {
    expect(threadListHref(repository, "issues", "is:issue state:open ")).toBe(
      "/ada/tools/issues",
    );
    expect(threadListHref(repository, "issues", "")).toBe("/ada/tools/issues");
    expect(threadListHref(repository, "pulls", "is:pr label:bug")).toBe(
      "/ada/tools/pulls?q=is%3Apr+label%3Abug",
    );
  });
});

describe("threadFilters", () => {
  test("turns a query into the list's parameters", () => {
    expect(
      threadFilters(
        parseIssueSearch(
          'label:bug label:"help wanted" author:@me no:assignee sort:updated-asc crash',
        ),
      ),
    ).toEqual({
      q: "crash",
      author: "@me",
      assignee: "none",
      label: ["bug", "help wanted"],
      sort: "updated",
      direction: "asc",
    });
  });
});

test("threadFilters cuts text the API would refuse", () => {
  expect(threadFilters(parseIssueSearch("a".repeat(300))).q).toHaveLength(200);
});

describe("ignoredFilters", () => {
  const ignored = (query: string, kind: "issues" | "pulls") =>
    ignoredFilters(query, parseIssueSearch(query), kind, repository);

  test("names what the list cannot apply, and nothing it can", () => {
    expect(
      ignored(
        "is:pr state:open review:approved repo:Ada/tools -label:bug repo:bob/site org:acme is:private team-review-requested:acme/infra",
        "pulls",
      ),
    ).toEqual([
      "-label:bug",
      "repo:bob/site",
      "org:acme",
      "is:private",
      "team-review-requested:acme/infra",
    ]);
  });

  test("counts reviews as out of place on issues", () => {
    expect(ignored("is:issue review:none", "issues")).toEqual(["review:none"]);
  });
});

describe("choose", () => {
  test("replaces every spelling of the state", () => {
    expect(choose("is:pr is:open crash", "state", "is:merged")).toBe(
      "is:pr is:merged crash",
    );
    expect(choose("is:pr is:merged", "state", "state:open")).toBe(
      "is:pr state:open",
    );
  });

  test("keeps the kind, which is not a state", () => {
    expect(choose("is:pr", "state", "state:open")).toBe("is:pr state:open");
  });

  test("turns off what is chosen again", () => {
    expect(choose("is:pr author:bob", "author", "author:bob")).toBe("is:pr");
    expect(choose("is:pr author:bob", "author", null)).toBe("is:pr");
  });

  test("lets no:assignee and an assignee replace each other", () => {
    expect(choose("assignee:bob", "assignee", "no:assignee")).toBe(
      "no:assignee",
    );
    expect(choose("no:assignee", "assignee", "assignee:bob")).toBe(
      "assignee:bob",
    );
  });
});

describe("chosen", () => {
  test("is the last of a repeated filter, and null without one", () => {
    expect(chosen("author:bob author:cy", "author")).toBe("author:cy");
    expect(chosen("is:pr", "state")).toBeNull();
  });
});

describe("toggleLabel", () => {
  test("adds beside other labels, and removes in any case", () => {
    expect(toggleLabel("label:bug", "help wanted")).toBe(
      'label:bug label:"help wanted"',
    );
    expect(toggleLabel('label:bug label:"Help Wanted"', "help wanted")).toBe(
      "label:bug",
    );
  });
});

describe("wordAt", () => {
  test("finds the qualifier under the caret", () => {
    expect(wordAt("is:pr label:bu crash", 14)).toEqual({
      start: 6,
      end: 14,
      key: "label",
      typed: "bu",
      wantsPeople: false,
    });
    expect(wordAt("author:", 7)).toMatchObject({
      key: "author",
      typed: "",
      wantsPeople: true,
    });
  });

  test("is an empty word after a space", () => {
    expect(wordAt("is:pr ", 6)).toMatchObject({
      start: 6,
      end: 6,
      key: null,
      typed: "",
    });
  });
});

describe("suggest", () => {
  test("offers qualifiers by prefix, and those of pull requests only there", () => {
    expect(
      texts(suggest("issues", { key: null, typed: "a" }, nothing)),
    ).toEqual(["author:", "assignee:"]);
    expect(suggest("issues", { key: null, typed: "rev" }, nothing)).toEqual([]);
    expect(
      texts(suggest("pulls", { key: null, typed: "rev" }, nothing)),
    ).toEqual(["review:", "review-requested:"]);
  });

  test("quotes a label with a space", () => {
    const labels = [
      { name: "bug", color: "ff0000" },
      { name: "help wanted", color: "00ff00" },
    ];
    expect(
      texts(
        suggest(
          "issues",
          { key: "label", typed: "WANT" },
          { ...nothing, labels },
        ),
      ),
    ).toEqual(['label:"help wanted"']);
    expect(
      suggest("issues", { key: "label", typed: "bug" }, { ...nothing, labels }),
    ).toEqual([]);
  });

  test("keeps people the API matched by display name", () => {
    const people = [{ username: "ada", name: "Countess Lovelace" }];
    expect(
      texts(
        suggest(
          "issues",
          { key: "author", typed: "love" },
          { ...nothing, people },
        ),
      ),
    ).toEqual(["author:ada"]);
  });

  test("has nothing for a qualifier it does not know", () => {
    expect(suggest("issues", { key: "milestone", typed: "" }, nothing)).toEqual(
      [],
    );
  });
});
