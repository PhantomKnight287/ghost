import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { NoMasterKeyToReplaceError } from '../../lib/encryption/encryption.errors.js';
import { MasterKeysService } from './master-keys.service.js';

type DataKey = typeof schema.dataKey.$inferSelect;

/** Moves data keys to the current master key without decrypting a secret (docs/0049). */
@Injectable()
export class MasterKeyRotationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly masterKeys: MasterKeysService,
  ) {}

  /** Data keys that another master key than the current one wrapped. */
  async staleKeys(): Promise<DataKey[]> {
    // Without this, a process started before the keys changed finds nothing stale, which reads as a finished rotation.
    if (!this.masterKeys.isReplacing) throw new NoMasterKeyToReplaceError();
    return this.db
      .select()
      .from(schema.dataKey)
      .where(ne(schema.dataKey.masterKeyId, this.masterKeys.current.id));
  }

  async rewrap(stale: DataKey) {
    const owner = stale.repositoryId
      ? { repositoryId: stale.repositoryId }
      : { organizationId: stale.organizationId! };
    await this.db
      .update(schema.dataKey)
      .set(this.masterKeys.wrap(owner, this.masterKeys.unwrap(owner, stale)))
      .where(
        and(
          eq(schema.dataKey.id, stale.id),
          // A later rotation may have rewrapped it since it was read, and its master key is the one that stays configured.
          eq(schema.dataKey.masterKeyId, stale.masterKeyId),
        ),
      );
  }
}
