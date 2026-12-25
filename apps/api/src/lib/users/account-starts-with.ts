import { schema } from '@ghost/db';
import { ilike, or } from 'drizzle-orm';

import { escapeLike } from '../db/sql.js';

/** Accounts found by typing the start of a username or of any word of a display name, as people pickers do. */
export function accountStartsWith(typed: string) {
  const prefix = `${escapeLike(typed)}%`;
  return or(
    ilike(schema.user.username, prefix),
    ilike(schema.user.name, prefix),
    ilike(schema.user.name, `% ${prefix}`),
  );
}
