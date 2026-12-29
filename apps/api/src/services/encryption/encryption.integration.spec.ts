import { randomBytes } from 'node:crypto';

import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import type { ConfigService } from '@nestjs/config';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  DataKeyOwner,
  SecretId,
} from '../../lib/encryption/data-key-owner.js';
import {
  DataKeyNotFoundError,
  InvalidMasterKeyError,
  MasterKeyNotConfiguredError,
  NoMasterKeyToReplaceError,
  SecretUnreadableError,
  UnknownMasterKeyError,
} from '../../lib/encryption/encryption.errors.js';
import { MasterKeyRotationService } from './master-key-rotation.service.js';
import { MasterKeysService } from './master-keys.service.js';
import { SecretEncryptionService } from './secret-encryption.service.js';

const CONNECTION = process.env.TEST_DATABASE_URL;

const USERS = ['user_encryption_owner', 'user_encryption_recipient'];
const ORGANIZATION = 'org_encryption';
const TOKEN: SecretId = { scope: 'actions', name: 'TOKEN' };
const OTHER: SecretId = { scope: 'actions', name: 'OTHER' };

// Needs a throwaway Postgres; the suite is skipped without one.
describe.skipIf(!CONNECTION)('secret encryption', () => {
  let db: Database;
  let pool: Pool;
  let app: { repositoryId: string };
  let other: { repositoryId: string };
  const organization = { organizationId: ORGANIZATION };
  const oldKey = randomBytes(32).toString('base64');
  const newKey = randomBytes(32).toString('base64');

  const withKeys = (current?: string, previous?: string) => {
    const config: Record<string, string | undefined> = {
      SECRETS_MASTER_KEY: current,
      SECRETS_MASTER_KEY_PREVIOUS: previous,
    };
    // A real ConfigService would read a key missing here from the shell's environment.
    const masterKeys = new MasterKeysService({
      get: (name: string) => config[name],
    } as unknown as ConfigService);
    return {
      secrets: new SecretEncryptionService(db, masterKeys),
      rotation: new MasterKeyRotationService(db, masterKeys),
    };
  };
  const dataKeyOf = async (owner: DataKeyOwner) => {
    const [row] = await db
      .select()
      .from(schema.dataKey)
      .where(
        'repositoryId' in owner
          ? eq(schema.dataKey.repositoryId, owner.repositoryId)
          : eq(schema.dataKey.organizationId, owner.organizationId),
      );
    return row;
  };
  const cleanUp = async () => {
    await db
      .delete(schema.organization)
      .where(eq(schema.organization.id, ORGANIZATION));
    await db.delete(schema.user).where(inArray(schema.user.id, USERS));
  };

  beforeAll(() => {
    ({ db, pool } = createDatabase({ connectionString: CONNECTION! }));
  });

  beforeEach(async () => {
    await cleanUp();
    await db.insert(schema.user).values(
      USERS.map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        username: id,
      })),
    );
    await db.insert(schema.organization).values({
      id: ORGANIZATION,
      name: 'Encryption',
      slug: 'encryption',
      createdAt: new Date(),
    });
    const repositories = await db
      .insert(schema.repository)
      .values(
        ['app', 'other'].map((slug) => ({
          name: slug,
          slug,
          ownerId: USERS[0],
        })),
      )
      .returning({ repositoryId: schema.repository.id });
    [app, other] = repositories;
  });

  afterAll(async () => {
    await cleanUp();
    await pool?.end();
  });

  it('decrypts what it encrypted for a repository and an organization', async () => {
    const { secrets } = withKeys(newKey);
    for (const owner of [app, organization]) {
      const sealed = await secrets.encrypt(owner, TOKEN, 'hunter2');
      expect(sealed).not.toContain('hunter2');
      expect(await secrets.decrypt(owner, TOKEN, sealed)).toBe('hunter2');
    }
  });

  it('creates one data key when the first secrets are saved at once', async () => {
    const { secrets } = withKeys(newKey);
    const names = ['A', 'B', 'C', 'D', 'E'];
    const sealed = await Promise.all(
      names.map((name) =>
        secrets.encrypt(app, { scope: 'actions', name }, `value of ${name}`),
      ),
    );
    expect(
      await Promise.all(
        names.map((name, i) =>
          secrets.decrypt(app, { scope: 'actions', name }, sealed[i]),
        ),
      ),
    ).toEqual(names.map((name) => `value of ${name}`));
  });

  it('refuses a value copied to another name or owner, data key included', async () => {
    const { secrets } = withKeys(newKey);
    const sealed = await secrets.encrypt(app, TOKEN, 'hunter2');

    await expect(secrets.decrypt(app, OTHER, sealed)).rejects.toThrow();
    await expect(secrets.decrypt(other, TOKEN, sealed)).rejects.toThrow(
      DataKeyNotFoundError,
    );

    const { wrappedKey, masterKeyId } = await dataKeyOf(app);
    await db
      .insert(schema.dataKey)
      .values({ ...other, wrappedKey, masterKeyId });
    await expect(secrets.decrypt(other, TOKEN, sealed)).rejects.toThrow();
  });

  it('still decrypts after the repository is transferred and renamed', async () => {
    const { secrets } = withKeys(newKey);
    const sealed = await secrets.encrypt(app, TOKEN, 'hunter2');
    await db
      .update(schema.repository)
      .set({ ownerId: USERS[1], slug: 'renamed' })
      .where(eq(schema.repository.id, app.repositoryId));
    expect(await secrets.decrypt(app, TOKEN, sealed)).toBe('hunter2');
  });

  it('stores nothing without a master key', async () => {
    for (const unusable of [undefined, ''])
      await expect(
        withKeys(unusable).secrets.encrypt(app, TOKEN, 'hunter2'),
      ).rejects.toThrow(MasterKeyNotConfiguredError);
    expect(await dataKeyOf(app)).toBeUndefined();
  });

  it('refuses to start with a malformed master key, naming the variable', () => {
    // What `openssl rand -hex 32` prints.
    const hex = randomBytes(32).toString('hex');
    expect(() => withKeys(hex)).toThrow(InvalidMasterKeyError);
    expect(() => withKeys(hex)).toThrow(/^SECRETS_MASTER_KEY is/);
    expect(() => withKeys(newKey, hex)).toThrow(
      /^SECRETS_MASTER_KEY_PREVIOUS is/,
    );
  });

  it('saves the first secret inside a transaction that locked the repository', async () => {
    const { secrets } = withKeys(newKey);
    const sealed = await db.transaction(async (tx) => {
      // Fails the test instead of hanging it, should the insert run on another connection.
      await tx.execute(
        sql`set local idle_in_transaction_session_timeout = '2s'`,
      );
      await tx
        .select()
        .from(schema.repository)
        .where(eq(schema.repository.id, app.repositoryId))
        .for('update');
      return secrets.encrypt(app, TOKEN, 'hunter2', tx);
    });
    expect(await secrets.decrypt(app, TOKEN, sealed)).toBe('hunter2');
  });

  it('names the missing master key instead of failing to decrypt', async () => {
    const sealed = await withKeys(oldKey).secrets.encrypt(
      app,
      TOKEN,
      'hunter2',
    );
    const { secrets } = withKeys(newKey);
    await expect(secrets.decrypt(app, TOKEN, sealed)).rejects.toThrow(
      UnknownMasterKeyError,
    );
    // Read first: waiting for it between starting `encrypt` and expecting it to fail leaves its rejection unhandled.
    const { masterKeyId } = await dataKeyOf(app);
    await expect(secrets.encrypt(app, OTHER, 'hunter3')).rejects.toThrow(
      masterKeyId,
    );
  });

  it('keeps every secret readable when a rotation stops halfway, and finishes on the next run', async () => {
    const before = withKeys(oldKey).secrets;
    const owners = [app, other, organization];
    const sealed = await Promise.all(
      owners.map((owner) => before.encrypt(owner, TOKEN, 'hunter2')),
    );
    const ours = new Set<string | null>([
      app.repositoryId,
      other.repositoryId,
      ORGANIZATION,
    ]);
    const { secrets, rotation } = withKeys(newKey, oldKey);
    const staleKeys = async () =>
      (await rotation.staleKeys()).filter((key) =>
        ours.has(key.repositoryId ?? key.organizationId),
      );
    const decrypted = (from: SecretEncryptionService) =>
      Promise.all(
        owners.map((owner, i) => from.decrypt(owner, TOKEN, sealed[i])),
      );

    const [first] = await staleKeys();
    await rotation.rewrap(first);
    expect(await staleKeys()).toHaveLength(2);
    expect(await decrypted(secrets)).toEqual(['hunter2', 'hunter2', 'hunter2']);

    for (const key of await staleKeys()) await rotation.rewrap(key);
    expect(await staleKeys()).toEqual([]);
    expect(await decrypted(withKeys(newKey).secrets)).toEqual([
      'hunter2',
      'hunter2',
      'hunter2',
    ]);
  });

  it('leaves a data key alone that a later rotation already rewrapped', async () => {
    await withKeys(oldKey).secrets.encrypt(app, TOKEN, 'hunter2');
    const read = await dataKeyOf(app);
    const newest = randomBytes(32).toString('base64');

    await withKeys(newest, oldKey).rotation.rewrap(read);
    const rewrapped = await dataKeyOf(app);
    await withKeys(newKey, oldKey).rotation.rewrap(read);
    expect(await dataKeyOf(app)).toEqual(rewrapped);
  });

  it('refuses to rotate unless a different previous master key is configured', async () => {
    await withKeys(oldKey).secrets.encrypt(app, TOKEN, 'hunter2');
    for (const previous of [undefined, oldKey])
      await expect(
        withKeys(oldKey, previous).rotation.staleKeys(),
      ).rejects.toThrow(NoMasterKeyToReplaceError);
    await expect(
      withKeys(undefined, oldKey).rotation.staleKeys(),
    ).rejects.toThrow(MasterKeyNotConfiguredError);
  });

  it('encrypts with a new data key once the old one is deleted', async () => {
    const { secrets } = withKeys(newKey);
    const leaked = await secrets.encrypt(app, TOKEN, 'hunter2');
    await db
      .delete(schema.dataKey)
      .where(eq(schema.dataKey.repositoryId, app.repositoryId));

    const replaced = await secrets.encrypt(app, TOKEN, 'hunter3');
    expect(await secrets.decrypt(app, TOKEN, replaced)).toBe('hunter3');
    await expect(secrets.decrypt(app, TOKEN, leaked)).rejects.toThrow(
      SecretUnreadableError,
    );
    await expect(secrets.decrypt(app, TOKEN, leaked)).rejects.toThrow('TOKEN');
  });

  describe('rotate-master-key', () => {
    // Runs the script itself, so its messages and its Nest module are tested too.
    const rotate = async (current: string, previous: string) => {
      vi.stubEnv('DATABASE_URL', CONNECTION!);
      vi.stubEnv('SECRETS_MASTER_KEY', current);
      vi.stubEnv('SECRETS_MASTER_KEY_PREVIOUS', previous);
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.resetModules();
      await import('../../scripts/rotate-master-key.js');
      const { exitCode } = process;
      process.exitCode = undefined;
      return { exitCode, output: log.mock.calls.flat().join('\n') };
    };

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      process.exitCode = undefined;
    });

    it('rewraps every data key', async () => {
      const sealed = await withKeys(oldKey).secrets.encrypt(
        app,
        TOKEN,
        'hunter2',
      );
      const { exitCode, output } = await rotate(newKey, oldKey);
      expect(output).toContain('SECRETS_MASTER_KEY_PREVIOUS can be removed');
      expect(exitCode).toBeUndefined();
      expect(await withKeys(newKey).secrets.decrypt(app, TOKEN, sealed)).toBe(
        'hunter2',
      );
    });

    it('names the master key an unfinished rotation left behind, then finishes with it', async () => {
      const newest = randomBytes(32).toString('base64');
      const sealed = await withKeys(oldKey).secrets.encrypt(
        app,
        TOKEN,
        'hunter2',
      );
      await withKeys(newKey).secrets.encrypt(other, TOKEN, 'hunter2');
      const { masterKeyId } = await dataKeyOf(app);

      const stuck = await rotate(newest, newKey);
      expect(stuck.output).toContain(masterKeyId);
      expect(stuck.output).not.toContain('Keep it set and run this again');
      expect(stuck.exitCode).toBe(1);

      expect((await rotate(newest, oldKey)).exitCode).toBeUndefined();
      expect(await withKeys(newest).secrets.decrypt(app, TOKEN, sealed)).toBe(
        'hunter2',
      );
    });

    it('asks for another run when a data key could not be rewrapped', async () => {
      await withKeys(oldKey).secrets.encrypt(app, TOKEN, 'hunter2');
      await db
        .update(schema.dataKey)
        .set({ wrappedKey: 'v1:' })
        .where(eq(schema.dataKey.repositoryId, app.repositoryId));
      const failed = vi.spyOn(console, 'error').mockImplementation(() => {});

      const { exitCode, output } = await rotate(newKey, oldKey);
      expect(failed.mock.calls.flat().join()).toContain(app.repositoryId);
      expect(output).toContain('Keep it set and run this again');
      expect(exitCode).toBe(1);
    });
  });

  it('deletes the data key with its repository', async () => {
    await withKeys(newKey).secrets.encrypt(app, TOKEN, 'hunter2');
    await db
      .delete(schema.repository)
      .where(eq(schema.repository.id, app.repositoryId));
    expect(await dataKeyOf(app)).toBeUndefined();
  });
});
