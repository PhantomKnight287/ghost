import { describe, expect, it } from "bun:test";

import {
  parseIssueSearch,
  qualifier,
  replaceTokens,
  searchTokens,
} from "./index";

describe("parseIssueSearch", () => {
  it("reads the qualifiers gh writes for issue list --search", () => {
    expect(
      parseIssueSearch(
        'repo:ada/tools is:issue is:open label:bug label:"help wanted" author:ada assignee:bob crash on start',
      ),
    ).toEqual({
      repos: [{ owner: "ada", name: "tools" }],
      owners: [],
      visibility: null,
      state: "open",
      isPullRequest: false,
      author: "ada",
      assignee: "bob",
      unassigned: false,
      review: null,
      sort: null,
      labels: ["bug", "help wanted"],
      merged: null,
      reviewRequested: undefined,
      text: "crash on start",
      ignored: [],
    });
  });

  it("ignores qualifiers Ghost cannot filter on instead of failing", () => {
    expect(
      parseIssueSearch(
        "repo:ada/tools milestone:v1 reason:completed sort:created-desc type:issue state:closed fix",
      ),
    ).toMatchObject({
      state: "closed",
      isPullRequest: false,
      labels: [],
      text: "fix",
    });
  });

  it("reads the qualifiers gh writes for pr status", () => {
    expect(
      parseIssueSearch(
        "repo:ada/tools state:open is:pr is:merged author:@me review-requested:@me",
      ),
    ).toMatchObject({
      isPullRequest: true,
      merged: true,
      author: "@me",
      reviewRequested: { login: "@me", direct: false },
    });
  });

  it("reads a review request for a user alone, or for a team by organization and slug", () => {
    expect(
      parseIssueSearch("repo:ada/tools user-review-requested:bob"),
    ).toMatchObject({ reviewRequested: { login: "bob", direct: true } });
    expect(
      parseIssueSearch("repo:ada/tools team-review-requested:acme/infra"),
    ).toMatchObject({
      reviewRequested: { organization: "acme", slug: "infra" },
    });
    expect(
      parseIssueSearch("repo:ada/tools team-review-requested:infra"),
    ).toMatchObject({ reviewRequested: undefined });
  });

  it("defaults to every state and both kinds", () => {
    expect(parseIssueSearch("repo:ada/tools")).toMatchObject({
      state: "all",
      isPullRequest: null,
      text: "",
    });
  });

  it("reads the repositories, owners and visibility gh search writes, any of which may repeat", () => {
    expect(
      parseIssueSearch(
        "build repo:ada/tools repo:bob/site repo:broken user:ada org:acme is:private type:issue",
      ),
    ).toMatchObject({
      repos: [
        { owner: "ada", name: "tools" },
        { owner: "bob", name: "site" },
      ],
      owners: ["ada", "acme"],
      visibility: "private",
      isPullRequest: false,
      text: "build",
    });
    expect(parseIssueSearch("is:public crash")).toMatchObject({
      repos: [],
      owners: [],
      visibility: "public",
      text: "crash",
    });
  });

  it("reads a sort, newest first unless it says otherwise", () => {
    expect(parseIssueSearch("sort:updated-asc").sort).toEqual({
      by: "updated",
      direction: "asc",
    });
    expect(parseIssueSearch("sort:comments").sort).toEqual({
      by: "comments",
      direction: "desc",
    });
    expect(parseIssueSearch("sort:reactions-desc").sort).toBeNull();
  });

  it("reads issues nobody is assigned to, and a review verdict", () => {
    expect(parseIssueSearch("no:assignee")).toMatchObject({ unassigned: true });
    expect(parseIssueSearch("no:milestone").unassigned).toBe(false);
    expect(parseIssueSearch("review:changes_requested").review).toBe(
      "changes_requested",
    );
    expect(parseIssueSearch("review:maybe").review).toBeNull();
  });
});

describe("what parseIssueSearch leaves out", () => {
  it("names each qualifier it does not know, and each value it cannot use", () => {
    const unusable = [
      "-label:bug",
      'milestone:"next one"',
      "is:locked",
      "state:stale",
      "type:discussion",
      "no:label",
      "review:maybe",
      "sort:reactions",
      "repo:tools",
      "team-review-requested:infra",
    ];
    const search = parseIssueSearch(`crash ${unusable.join(" ")} label:bug`);
    expect(search.ignored).toEqual(unusable);
    expect(search).toMatchObject({ text: "crash", labels: ["bug"] });
  });

  it("keeps a filter it knows beside a value it does not", () => {
    expect(
      parseIssueSearch("review:approved review:maybe sort:comments sort:x"),
    ).toMatchObject({
      review: "approved",
      sort: { by: "comments" },
      ignored: ["review:maybe", "sort:x"],
    });
  });

  it("takes a question about reviews as one about pull requests, unless told otherwise", () => {
    expect(parseIssueSearch("review:approved").isPullRequest).toBe(true);
    expect(parseIssueSearch("review-requested:bob").isPullRequest).toBe(true);
    expect(parseIssueSearch("review:none is:issue").isPullRequest).toBe(false);
  });
});

describe("searchTokens", () => {
  it("says where each token starts and what it means", () => {
    expect(searchTokens('fix  label:"help wanted" "two words"')).toEqual([
      { text: "fix", start: 0, key: null, value: "fix" },
      {
        text: 'label:"help wanted"',
        start: 5,
        key: "label",
        value: "help wanted",
      },
      { text: '"two words"', start: 25, key: null, value: "two words" },
    ]);
  });
});

describe("qualifier", () => {
  it("quotes only a value with a space", () => {
    expect(qualifier("label", "bug")).toBe("label:bug");
    expect(qualifier("label", "help wanted")).toBe('label:"help wanted"');
  });
});

describe("a value with quotes in it", () => {
  it("comes back from a filter exactly as it was", () => {
    for (const name of [
      "bug",
      "help wanted",
      'needs "review" now',
      '"bug"',
      'say "',
      "C:\\dir",
      'C:\\my "dir"\\',
    ]) {
      const query = `is:issue ${qualifier("label", name)} crash`;
      expect(parseIssueSearch(query)).toMatchObject({
        labels: [name],
        text: "crash",
      });
    }
  });

  it("leaves a quote that is never closed to its own word", () => {
    expect(parseIssueSearch('5" screen label:bug')).toMatchObject({
      labels: ["bug"],
      text: "5 screen",
    });
    expect(parseIssueSearch('label:"help wanted is:open')).toMatchObject({
      labels: ["help"],
      state: "open",
    });
  });
});

describe("replaceTokens", () => {
  const author = ({ key }: { key: string | null }) => key === "author";

  it("puts the new token where the old one stood, and drops repeats", () => {
    expect(
      replaceTokens("is:issue author:ada crash author:bob", author, [
        "author:cy",
      ]),
    ).toBe("is:issue author:cy crash");
  });

  it("adds at the end when nothing is replaced, and removes when nothing is added", () => {
    expect(replaceTokens("is:issue", author, ["author:cy"])).toBe(
      "is:issue author:cy",
    );
    expect(replaceTokens("is:issue author:ada", author, [])).toBe("is:issue");
  });

  it("keeps quoted words as they were written", () => {
    expect(
      replaceTokens('"two words" author:ada label:"help wanted"', author, []),
    ).toBe('"two words" label:"help wanted"');
  });
});
