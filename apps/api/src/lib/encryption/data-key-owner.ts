/** A repository or an organization, each of which encrypts its secrets with a data key of its own. */
export type DataKeyOwner =
  | { repositoryId: string }
  | { organizationId: string };

/** What kind of secret a name belongs to, so secrets of two kinds cannot be swapped even under one name. A scope never contains a colon, which separates it from the name. */
export type SecretScope = 'actions';

export type SecretId = { scope: SecretScope; name: string };

/** Names the owner by its id, which a rename or a transfer leaves unchanged. */
export function ownerContext(owner: DataKeyOwner) {
  return 'repositoryId' in owner
    ? `repository:${owner.repositoryId}`
    : `organization:${owner.organizationId}`;
}

export function secretContext(owner: DataKeyOwner, { scope, name }: SecretId) {
  return `${ownerContext(owner)}:${scope}:${name}`;
}
