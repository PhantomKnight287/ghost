export type UrlFilter = {
  /** The query parameter it is kept in. */
  name: string;
  label: string;
  options: { text: string; label: string; hint?: string }[];
  /** For a list too long to read through. */
  searchable?: boolean;
};

/** The page with some of its query parameters set, or dropped where null. Another set of results starts from its first page, so the cursors go. */
export function filterHref(
  pathname: string,
  params: Iterable<[string, string]>,
  changes: Record<string, string | null>,
) {
  const next = new URLSearchParams([...params]);
  for (const name of ["cursor", "prev"]) next.delete(name);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) next.delete(name);
    else next.set(name, value);
  }
  return next.size > 0 ? `${pathname}?${next}` : pathname;
}

type Query = Record<string, string | string[] | undefined>;

/** The first of a repeated parameter, which is the one the menus read. */
export const firstOf = (value: Query[string]) =>
  Array.isArray(value) ? value[0] : value;

/** A parameter's value when it is one the API takes, so that a mistyped link shows the whole list instead of an error. */
export function oneOf<Value extends string>(
  value: Query[string],
  allowed: readonly Value[],
) {
  return allowed.find((option) => option === firstOf(value));
}

const text = (value: Query[string], max: number) =>
  firstOf(value)?.trim().slice(0, max) || undefined;

/** The filters every listing of repositories reads from its URL, by the names the API gives them. Signed out there is no visibility to choose, so a link that carries one still lists what is public. */
export const repositoryFilters = (query: Query, signedIn: boolean) => ({
  language: text(query.language, 100),
  visibility: signedIn
    ? oneOf(query.visibility, ["public", "private"])
    : undefined,
  sort: oneOf(query.sort, ["updated", "name", "stars"]),
  direction: oneOf(query.direction, ["asc", "desc"]),
});

export const REPOSITORY_TYPES = ["source", "fork"] as const;

export const VISIBILITY_FILTER: UrlFilter = {
  name: "visibility",
  label: "Visibility",
  options: [
    { text: "public", label: "Public" },
    { text: "private", label: "Private" },
  ],
};

export const TYPE_FILTER: UrlFilter = {
  name: "type",
  label: "Type",
  options: [
    { text: "source", label: "Sources" },
    { text: "fork", label: "Forks" },
  ],
};

export const languageMenu = (languages: string[]): UrlFilter => ({
  name: "language",
  label: "Language",
  searchable: true,
  options: languages.map((name) => ({ text: name, label: name })),
});

export const REPOSITORY_SORT: UrlFilter = {
  name: "sort",
  label: "Sort",
  options: [
    { text: "updated", label: "Last updated" },
    { text: "name", label: "Name" },
    { text: "stars", label: "Most stars" },
  ],
};
