/** Splits `org:acme user:alice repo:acme/tools rest of query` into the owner and repository it names and the text left to match. `org:` and `user:` both name the owner in `/owner/repo`, which `repo:` names too; the last one given wins. Inside quotes they are text like any other. */
export function repositoryQualifiers(query: string) {
  let owner: string | null = null;
  let name: string | null = null;
  const rest = (query.match(/(?:"[^"]*"|[^\s"]|")+/g) ?? [])
    .filter((token) => {
      const match =
        /^(?:org|user):([^\s"]+)$/i.exec(token) ??
        /^repo:([^\s/"]+)\/([^\s/"]+)$/i.exec(token);
      if (match) {
        owner = match[1];
        name = match[2] ?? null;
      }
      return !match;
    })
    .join(' ')
    .trim();
  return { owner, name, rest };
}
