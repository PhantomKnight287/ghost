/** The filter keeping one language's files. */
export const languageFilter = (name: string) =>
  `lang:${/\s/.test(name) ? `"${name}"` : name}`;

/** The filter keeping one repository's files, by its `owner/name`. */
export const repositoryFilter = (name: string) => `repo:${name}`;

/** The filter keeping the files under a directory. A space or quote would end the word, so those go by their code. */
export const pathFilter = (directory: string) =>
  `file:^${directory
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/[\s"]/g, (char) => `\\x{${char.charCodeAt(0).toString(16)}}`)}/`;

/** The query's outermost terms: words, filters, `or`, and whole bracketed groups, whose insides are left alone. A space in quotes or brackets, or a bracket after a backslash, ends nothing. */
function termsOf(query: string) {
  const terms: string[] = [];
  let term = "";
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < query.length; i++) {
    const char = query[i]!;
    if (!quoted && depth === 0 && /\s/.test(char)) {
      if (term) terms.push(term);
      term = "";
      continue;
    }
    term += char;
    if (char === "\\") term += query[++i] ?? "";
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === "(") depth++;
    else if (!quoted && char === ")") depth = Math.max(0, depth - 1);
  }
  return term ? [...terms, term] : terms;
}

/** Languages and repositories are named in any case; two directories can differ by case alone. */
const isSame = (term: string, filter: string) =>
  filter.startsWith("file:")
    ? term === filter
    : term.toLowerCase() === filter.toLowerCase();

/** Whether `filter` narrows the whole query, and not one side of an `or`. */
export function hasFilter(query: string, filter: string) {
  const terms = termsOf(query);
  return !terms.includes("or") && terms.some((term) => isSame(term, filter));
}

/** The query narrowed by `filter` in place of its other one of that kind, since no file has two languages or is in two repositories; or without it, when it is already on. */
export function toggleFilter(query: string, filter: string) {
  const terms = termsOf(query);
  // Beside an `or`, a filter would narrow only the side it stands on, and one already there belongs to its side.
  if (terms.includes("or")) return `(${query.trim()}) ${filter}`;
  const kind =
    ["lang:", "repo:"].find((name) => filter.startsWith(name)) ?? "file:^";
  const isKind = (term: string) =>
    (kind === "file:^" ? term : term.toLowerCase()).startsWith(kind);
  const rest = terms.filter((term) => !isKind(term));
  return (hasFilter(query, filter) ? rest : [...rest, filter]).join(" ");
}
