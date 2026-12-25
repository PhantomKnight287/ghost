import { atLeast, type Role } from '@ghost/permissions';

import { NotCommentAuthorError } from './issues.errors.js';
import { onlyTogglesTasks } from './task-toggles.js';

/** Only its author rewrites a comment or review, so nobody's words are changed under their name; anyone with `write` may still tick its tasks. `before` is read under the lock the edit is written under. */
export function assertMayEdit({
  authorId,
  requesterId,
  viewerRole,
  before,
  after,
}: {
  authorId: string | null;
  requesterId: string;
  viewerRole: Role | null;
  before: string | null;
  after: string | null;
}) {
  if (authorId === requesterId) return;
  if (!atLeast(viewerRole, 'write') || !onlyTogglesTasks(before, after))
    throw new NotCommentAuthorError();
}
