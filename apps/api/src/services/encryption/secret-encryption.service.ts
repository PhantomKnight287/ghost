import { randomBytes } from 'node:crypto';

import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import type { Executor } from '../../lib/db/executor.js';
import { seal, unseal } from '../../lib/encryption/aes-gcm.js';
import {
  type DataKeyOwner,
  type SecretId,
  secretContext,
} from '../../lib/encryption/data-key-owner.js';
import {
  DataKeyNotFoundError,
  SecretUnreadableError,
} from '../../lib/encryption/encryption.errors.js';
import { MasterKeysService } from './master-keys.service.js';

const wrappedKeyColumns = {
  wrappedKey: schema.dataKey.wrappedKey,
  masterKeyId: schema.dataKey.masterKeyId,
};

/** Encrypts the secrets of a repository or an organization with its data key (docs/0049). A value decrypts only for the owner, scope and name it was encrypted for. */
@Injectable()
export class SecretEncryptionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly masterKeys: MasterKeysService,
  ) {}

  /** The owner's first secret also creates its data key. Inside a transaction, pass it as `executor`: on another connection the insert would wait for any lock it holds on the owner's row, forever. */
  async encrypt(
    owner: DataKeyOwner,
    secret: SecretId,
    value: string,
    executor: Executor = this.db,
  ) {
    const [wrapped] = await executor
      .insert(schema.dataKey)
      .values({ ...owner, ...this.masterKeys.wrap(owner, randomBytes(32)) })
      // Changes nothing: DO NOTHING would not return the row of an owner that already has a key.
      .onConflictDoUpdate({
        target:
          'repositoryId' in owner
            ? schema.dataKey.repositoryId
            : schema.dataKey.organizationId,
        set: { id: sql`${schema.dataKey.id}` },
      })
      .returning(wrappedKeyColumns);
    return seal(
      this.masterKeys.unwrap(owner, wrapped),
      value,
      secretContext(owner, secret),
    );
  }

  async decrypt(owner: DataKeyOwner, secret: SecretId, sealed: string) {
    const [wrapped] = await this.db
      .select(wrappedKeyColumns)
      .from(schema.dataKey)
      .where(
        'repositoryId' in owner
          ? eq(schema.dataKey.repositoryId, owner.repositoryId)
          : eq(schema.dataKey.organizationId, owner.organizationId),
      );
    if (!wrapped) throw new DataKeyNotFoundError();
    const dataKey = this.masterKeys.unwrap(owner, wrapped);
    try {
      return unseal(dataKey, sealed, secretContext(owner, secret)).toString(
        'utf8',
      );
    } catch (error) {
      throw new SecretUnreadableError(secret.name, error);
    }
  }
}
