// A quoted part may hold spaces, as in `lang:"Jupyter Notebook"`.
const TOKEN = /(?:"(?:\\.|[^"\\])*"|\S)+/g;

/** The filter keeping one language's files. */
export const languageFilter = (name: string) =>
  `lang:${/\s/.test(name) ? `"${name}"` : name}`;

/** The filter keeping the files under a directory. A space or quote would end the word, so those go by their code. */
export const pathFilter = (directory: string) =>
  `file:^${directory
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(
      /[\s"]/g,
      (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
    )}/`;

export const hasFilter = (query: string, filter: string) =>
  (query.match(TOKEN) ?? []).some(
    (token) => token.toLowerCase() === filter.toLowerCase(),
  );

/** The query narrowed by `filter` in place of its other one of that kind, since no file has two languages; or without it, when it is already on. */
export function toggleFilter(query: string, filter: string) {
  const kind = filter.startsWith("lang:") ? "lang:" : "file:^";
  const rest = (query.match(TOKEN) ?? []).filter(
    (token) => !token.startsWith(kind),
  );
  if (hasFilter(query, filter)) return rest.join(" ");
  const text = rest.join(" ");
  // Beside an `or`, a filter would narrow only the half it stands next to.
  return rest.includes("or") && !/^\([^()]*\)( |$)/.test(text)
    ? `(${text}) ${filter}`
    : `${text} ${filter}`.trim();
}
