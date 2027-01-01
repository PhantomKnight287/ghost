const TOKEN = /(-?[\w-]+):("[^"]*"|\S+)|("[^"]*"|\S+)/g;

export type SearchToken = {
  /** As written, quotes included. */
  text: string;
  /** Where `text` starts in the query. */
  start: number;
  /** The qualifier's name, null for a plain word or phrase. */
  key: string | null;
  /** Without its quotes. */
  value: string;
};

/** The qualifiers and words of a query, in order. */
export function searchTokens(query: string): SearchToken[] {
  return [...query.matchAll(TOKEN)].map((match) => ({
    text: match[0],
    start: match.index,
    key: match[1] ?? null,
    value: (match[2] ?? match[3]!).replace(/^"|"$/g, ""),
  }));
}

/** `label:"help wanted"`: a value holding a space has to be quoted to stay one value. */
export function qualifier(key: string, value: string) {
  return `${key}:${/\s/.test(value) ? `"${value}"` : value}`;
}

/** The query with every token `replaces` picks taken out and `added` put where the first of them stood, or at the end when none did. */
export function replaceTokens(
  query: string,
  replaces: (token: SearchToken) => boolean,
  added: string[],
) {
  const tokens = searchTokens(query);
  const at = tokens.findIndex(replaces);
  const kept = (part: SearchToken[]) =>
    part.filter((token) => !replaces(token)).map(({ text }) => text);
  const split = at === -1 ? tokens.length : at;
  return [
    ...kept(tokens.slice(0, split)),
    ...added,
    ...kept(tokens.slice(split)),
  ].join(" ");
}

const SORTS = ["created", "updated", "comments"] as const;
const REVIEWS = ["none", "approved", "changes_requested"] as const;

/** GitHub's issue search syntax, as far as Ghost's issue filters reach. Qualifiers Ghost cannot apply are dropped, as GitHub drops unknown ones. */
export function parseIssueSearch(query: string) {
  const result = {
    /** Repeated `repo:`, `user:` and `org:` each widen the search, as GitHub's legacy syntax reads them. */
    repos: [] as { owner: string; name: string }[],
    /** `user:` and `org:` both name a repository owner. */
    owners: [] as string[],
    visibility: null as "public" | "private" | null,
    state: "all" as "open" | "closed" | "all",
    isPullRequest: null as boolean | null,
    /** `is:merged` true, `is:unmerged` false; either one means pull requests only. */
    merged: null as boolean | null,
    author: undefined as string | undefined,
    assignee: undefined as string | undefined,
    /** `no:assignee`. */
    unassigned: false,
    /** Where the reviewers' standing verdicts leave a pull request. */
    review: null as (typeof REVIEWS)[number] | null,
    /** `sort:updated-asc`; without a direction, newest or most first. */
    sort: null as {
      by: (typeof SORTS)[number];
      direction: "asc" | "desc";
    } | null,
    /** `direct` false also matches requests to the user's teams, as `review-requested:` does. */
    reviewRequested: undefined as
      | { login: string; direct: boolean }
      | { organization: string; slug: string }
      | undefined,
    labels: [] as string[],
    text: "",
    /** The qualifiers left out for a name or value Ghost does not know, as written. */
    ignored: [] as string[],
  };
  const words: string[] = [];
  for (const { key, value, text } of searchTokens(query)) {
    const ignore = () => result.ignored.push(text);
    switch (key) {
      case null:
        words.push(value);
        break;
      case "repo": {
        const [owner, name] = value.split("/");
        if (owner && name) result.repos.push({ owner, name });
        else ignore();
        break;
      }
      case "user":
      case "org":
        result.owners.push(value);
        break;
      case "is":
        if (value === "open" || value === "closed") result.state = value;
        else if (value === "public" || value === "private")
          result.visibility = value;
        else if (value === "issue" || value === "pr")
          result.isPullRequest = value === "pr";
        else if (value === "merged" || value === "unmerged") {
          result.isPullRequest = true;
          result.merged = value === "merged";
        } else ignore();
        break;
      case "state":
        if (value === "open" || value === "closed") result.state = value;
        else ignore();
        break;
      case "type":
        if (value === "issue" || value === "pr")
          result.isPullRequest = value === "pr";
        else ignore();
        break;
      case "author":
        result.author = value;
        break;
      case "assignee":
        result.assignee = value;
        break;
      case "no":
        if (value === "assignee") result.unassigned = true;
        else ignore();
        break;
      case "review":
        result.review = REVIEWS.find((review) => review === value) ?? null;
        if (!result.review) ignore();
        break;
      case "sort": {
        const [name, direction] = value.split("-");
        const by = SORTS.find((sort) => sort === name);
        if (by)
          result.sort = { by, direction: direction === "asc" ? "asc" : "desc" };
        else ignore();
        break;
      }
      case "review-requested":
      case "user-review-requested":
        result.reviewRequested = {
          login: value,
          direct: key === "user-review-requested",
        };
        break;
      case "team-review-requested": {
        const [organization, slug] = value.split("/");
        if (organization && slug)
          result.reviewRequested = { organization, slug };
        else ignore();
        break;
      }
      case "label":
        result.labels.push(value);
        break;
      default:
        ignore();
    }
  }
  // Only a pull request is reviewed, so asking about reviews asks for those.
  if (result.review || result.reviewRequested) result.isPullRequest ??= true;
  result.text = words.join(" ");
  return result;
}
