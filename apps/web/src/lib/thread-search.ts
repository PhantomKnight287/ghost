import {
  type parseIssueSearch,
  qualifier,
  replaceTokens,
  type SearchToken,
  searchTokens,
} from "@ghost/issue-search";

export type ThreadKind = "issues" | "pulls";

/** What each list shows when the URL has no query. */
export const DEFAULT_THREAD_QUERY = {
  issues: "is:issue state:open",
  pulls: "is:pr state:open",
} satisfies Record<ThreadKind, string>;

export const threadListHref = (
  { username, repo }: { username: string; repo: string },
  kind: ThreadKind,
  query: string,
) => {
  const pathname = `/${username}/${repo}/${kind}`;
  return query.trim() && query.trim() !== DEFAULT_THREAD_QUERY[kind]
    ? `${pathname}?${new URLSearchParams({ q: query.trim() })}`
    : pathname;
};

/** The longest text the API searches for; it refuses anything longer. */
export const MAX_TEXT = 200;

/** The list parameters issues and pull requests share, out of a parsed query. */
export function threadFilters(search: ReturnType<typeof parseIssueSearch>) {
  return {
    q: search.text.slice(0, MAX_TEXT) || undefined,
    author: search.author,
    assignee: search.unassigned ? "none" : search.assignee,
    label: search.labels,
    sort: search.sort?.by,
    direction: search.sort?.direction,
  };
}

/** What a list leaves out of its query, as written: what the parser does not know, and what has no meaning on one repository's list of this kind. */
export function ignoredFilters(
  query: string,
  search: ReturnType<typeof parseIssueSearch>,
  kind: ThreadKind,
  { username, repo }: { username: string; repo: string },
) {
  const elsewhere = ({ key, value }: SearchToken) =>
    (key === "repo" &&
      value.toLowerCase() !== `${username}/${repo}`.toLowerCase()) ||
    ["user", "org", "user-review-requested", "team-review-requested"].includes(
      key ?? "",
    ) ||
    (key === "is" && ["public", "private"].includes(value)) ||
    (kind === "issues" && isReview({ key }));
  return searchTokens(query)
    .filter((token) => search.ignored.includes(token.text) || elsewhere(token))
    .map(({ text }) => text);
}

const isState = ({ key, value }: SearchToken) =>
  key === "state" ||
  (key === "is" && ["open", "closed", "merged", "unmerged"].includes(value));
const isAssignee = ({ key, value }: SearchToken) =>
  key === "assignee" || (key === "no" && value === "assignee");
const isReview = ({ key }: Pick<SearchToken, "key">) =>
  key === "review" || key === "review-requested";

/** Which tokens each menu speaks for, so that choosing in it replaces what was typed by hand too. */
const OWNED = {
  state: isState,
  author: ({ key }: SearchToken) => key === "author",
  assignee: isAssignee,
  review: isReview,
  sort: ({ key }: SearchToken) => key === "sort",
};
export type SingleFilter = keyof typeof OWNED;

/** The token a filter stands at, as `key:value`, or null when it is off. Of several the one the list applies: `no:assignee` over any assignee, else the last. */
export function chosen(query: string, filter: SingleFilter) {
  const tokens = searchTokens(query).filter(OWNED[filter]);
  const token = tokens.find(({ key }) => key === "no") ?? tokens.at(-1);
  return token?.key ? qualifier(token.key, token.value) : null;
}

/** The query with `filter` at `token`, or off when that is null. */
export const setFilter = (
  query: string,
  filter: SingleFilter,
  token: string | null,
) => replaceTokens(query, OWNED[filter], token === null ? [] : [token]);

/** As `setFilter`, but the token the filter already stands at turns it off. */
export const toggleChoice = (
  query: string,
  filter: SingleFilter,
  token: string,
) => setFilter(query, filter, token === chosen(query, filter) ? null : token);

/** Labels are matched in any case, as the API does. */
const isLabel =
  (name: string) =>
  ({ key, value }: SearchToken) =>
    key === "label" && value.toLowerCase() === name.toLowerCase();

/** The query asking for a label too, once however often it is added. */
export const withLabel = (query: string, name: string) =>
  searchTokens(query).some(isLabel(name))
    ? query
    : replaceTokens(query, () => false, [qualifier("label", name)]);

/** Adds a label to the query, or takes it out when it is there. */
export const toggleLabel = (query: string, name: string) =>
  searchTokens(query).some(isLabel(name))
    ? replaceTokens(query, isLabel(name), [])
    : withLabel(query, name);

/** What was typed, asked of issues or of pull requests, whichever of the two it names itself. */
export const ofKind = (query: string, kind: ThreadKind) =>
  [
    kind === "issues" ? "is:issue" : "is:pr",
    replaceTokens(
      query,
      ({ key, value }) =>
        (key === "is" || key === "type") && ["issue", "pr"].includes(value),
      [],
    ),
  ]
    .filter(Boolean)
    .join(" ");

export type Suggestion = {
  /** What is written into the query. */
  text: string;
  label: string;
  hint?: string;
  color?: string;
};

export const SORT_OPTIONS: Suggestion[] = [
  { text: "sort:created-desc", label: "Newest" },
  { text: "sort:created-asc", label: "Oldest" },
  { text: "sort:comments-desc", label: "Most commented" },
  { text: "sort:updated-desc", label: "Recently updated" },
  { text: "sort:updated-asc", label: "Least recently updated" },
];
export const REVIEW_OPTIONS: Suggestion[] = [
  { text: "review-requested:@me", label: "Awaiting your review" },
  { text: "review:none", label: "No reviews" },
  { text: "review:approved", label: "Approved" },
  { text: "review:changes_requested", label: "Changes requested" },
];

const QUALIFIERS: { key: string; hint: string; kind?: ThreadKind }[] = [
  { key: "state", hint: "open or closed" },
  { key: "author", hint: "who opened it" },
  { key: "label", hint: "carries a label" },
  { key: "assignee", hint: "who works on it" },
  { key: "no", hint: "nobody is assigned" },
  { key: "is", hint: "merged", kind: "pulls" },
  { key: "review", hint: "where its review stands", kind: "pulls" },
  { key: "review-requested", hint: "whose review it awaits", kind: "pulls" },
  { key: "sort", hint: "order of the list" },
];

/** Qualifiers whose values are people, looked up as they are typed. */
const PEOPLE = ["author", "assignee", "review-requested"];

/** The word being typed at `caret`: where it starts and ends, the qualifier it gives a value to, and what of it is typed. */
export function wordAt(query: string, caret: number) {
  const token = searchTokens(query).find(
    ({ start, text }) => start < caret && caret <= start + text.length,
  );
  const before = query.slice(0, caret);
  // A quote still open takes in the spaces after it, though as a query it would end at the first.
  const open = /(?:^|\s)([\w-]+:"(?:\\.|[^"\\])*)$/.exec(before)?.[1];
  const start = open ? caret - open.length : (token?.start ?? caret);
  const end = token ? token.start + token.text.length : caret;
  const [, key = null, typed = query.slice(start, caret)] =
    /^([\w-]+):"?(.*)$/.exec(query.slice(start, caret)) ?? [];
  return {
    start,
    end,
    key,
    typed: typed.replace(/\\(["\\])/g, "$1"),
    wantsPeople: PEOPLE.includes(key ?? ""),
  };
}

/** The query with the word at the caret finished as `suggestion`, and where the caret goes. A qualifier's name waits for its value; anything else is done with. */
export function complete(
  query: string,
  { start, end }: Pick<ReturnType<typeof wordAt>, "start" | "end">,
  { text }: Suggestion,
) {
  const isDone = !text.endsWith(":");
  const before = `${query.slice(0, start)}${text}${isDone ? " " : ""}`;
  const after = query.slice(end);
  return {
    query: before + (isDone ? after.trimStart() : after),
    caret: before.length,
  };
}

/** What could finish the word at the caret: qualifier names, or values of the one begun. A value already written in full suggests nothing. */
export function suggest(
  kind: ThreadKind,
  { key, typed }: Pick<ReturnType<typeof wordAt>, "key" | "typed">,
  {
    labels,
    people,
  }: {
    labels: { name: string; color: string; description?: string | null }[];
    people: { username: string; name: string }[];
  },
): Suggestion[] {
  const wanted = typed.toLowerCase();
  if (key === null) {
    return QUALIFIERS.filter(
      (one) => (!one.kind || one.kind === kind) && one.key.startsWith(wanted),
    ).map((one) => ({
      text: `${one.key}:`,
      label: `${one.key}:`,
      hint: one.hint,
    }));
  }
  const values: Record<string, Suggestion[]> = {
    state: ["open", "closed"].map((value) => ({
      text: `state:${value}`,
      label: value,
    })),
    is: [{ text: "is:merged", label: "merged" }],
    no: [{ text: "no:assignee", label: "assignee" }],
    label: labels.map(({ name, color, description }) => ({
      text: qualifier("label", name),
      label: name,
      hint: description ?? undefined,
      color,
    })),
    review: REVIEW_OPTIONS.filter(({ text }) => text.startsWith("review:")),
    sort: SORT_OPTIONS,
  };
  const options = PEOPLE.includes(key)
    ? [
        { text: `${key}:@me`, label: "@me", hint: "you" },
        ...people.map(({ username, name }) => ({
          text: `${key}:${username}`,
          label: username,
          hint: name,
        })),
      ]
    : (values[key] ?? []);
  const valueOf = ({ text }: Suggestion) =>
    searchTokens(text)[0]!.value.toLowerCase();
  if (options.some((option) => valueOf(option) === wanted)) return [];
  return options.filter(
    (option) =>
      valueOf(option).includes(wanted) ||
      option.label.toLowerCase().includes(wanted) ||
      // The API matched people by name already.
      (PEOPLE.includes(key) && option.label !== "@me"),
  );
}
