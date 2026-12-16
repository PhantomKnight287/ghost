import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  createDatabase,
  createPool,
  type Database,
  type Pool,
} from '@ghost/db';

import { positiveInteger } from '../lib/config/positive-integer.js';

export const DATABASE_CONNECTION = 'DATABASE_CONNECTION';
export const DATABASE = 'DATABASE';
/** Connections that hold a running merge's advisory lock for the whole merge, kept apart so merges cannot starve the main pool. */
export const MERGE_LOCK_POOL = 'MERGE_LOCK_POOL';

type Connection = { db: Database; pool: Pool };

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: DATABASE_CONNECTION,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Connection =>
        createDatabase({
          connectionString: config.getOrThrow<string>('DATABASE_URL'),
        }),
    },
    {
      provide: DATABASE,
      inject: [DATABASE_CONNECTION],
      useFactory: ({ db }: Connection) => db,
    },
    {
      provide: MERGE_LOCK_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Pool =>
        createPool({
          connectionString: config.getOrThrow<string>('DATABASE_URL'),
          max: positiveInteger(config, 'MERGE_LOCK_CONNECTIONS', 10),
          // MergeRequestsService refuses a merge when the pool is full; this only bounds a race to its last connection.
          connectionTimeoutMillis: 5000,
        }),
    },
  ],
  exports: [DATABASE, DATABASE_CONNECTION, MERGE_LOCK_POOL],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly connection: Connection,
    @Inject(MERGE_LOCK_POOL) private readonly mergeLocks: Pool,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.connection.pool.end(), this.mergeLocks.end()]);
  }
}
