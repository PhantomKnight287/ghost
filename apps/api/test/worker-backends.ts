import type { TestProject } from 'vitest/node';

import { createPool } from '@ghost/db';
import { migrateTestDatabase } from './migrate.js';

/** How many a Redis server has unless configured otherwise. */
const REDIS_DATABASES = 16;
/** Where the workers' start when none is named: the upper half, clear of 0, which everything else uses. */
const FIRST_REDIS_DATABASE = 8;

/** Each worker runs one file at a time against backends of its own, so files run side by side without seeing each other's rows, objects or counters. Workers count from 1. */
export const databaseOf = (url: string, worker: number) => {
  const own = new URL(url);
  own.pathname += `_w${worker}`;
  return own.toString();
};
export const bucketOf = (bucket: string, worker: number) =>
  `${bucket}-w${worker}`;
/** Counts on from the database `url` names, or from `FIRST_REDIS_DATABASE`, so databases before it are never touched. */
export const redisOf = (url: string, worker: number) => {
  const own = new URL(url);
  // As ioredis reads it: the path, then `?db=`.
  const first = Number(
    own.pathname.slice(1) || own.searchParams.get('db') || FIRST_REDIS_DATABASE,
  );
  const database = first + worker - 1;
  if (database >= REDIS_DATABASES)
    throw new Error(
      `Worker ${worker} would need Redis database ${database}, and the last is ${REDIS_DATABASES - 1}. Name a lower one in TEST_REDIS_URL, or lower --maxWorkers.`,
    );
  own.pathname = `/${database}`;
  return own.toString();
};

export const workersOf = (project: TestProject) =>
  Array.from(
    { length: project.vitest.config.maxWorkers },
    (_, index) => index + 1,
  );

/** Postgres cuts a longer name short, which would make one worker's database another's. */
const MAX_NAME_BYTES = 63;

/** Creates every worker's database afresh, migrated and with the built-in rows. The first is migrated and the rest are copies of it, which is far faster. `prepareRest` sets up the other backends once the run has `url` to itself. Returns what to call once the run is over: until then, another run on the same `url` is refused, as it would drop these while they are in use. */
export async function createWorkerDatabases(
  url: string,
  workers: number[],
  prepareRest?: () => Promise<void>,
) {
  const pool = createPool({ connectionString: url });
  // One connection throughout, since the lock lasts as long as the connection that took it.
  const admin = await pool.connect();
  const release = async () => {
    admin.release();
    await pool.end();
  };
  try {
    const { rows } = await admin.query<{ locked: boolean }>(
      `select pg_try_advisory_lock(hashtextextended('ghost test run', 0)) as locked`,
    );
    if (!rows[0]?.locked) {
      throw new Error(
        'Another test run is using this TEST_DATABASE_URL. Wait for it to end, or name another database.',
      );
    }
    const nameOf = (worker: number) => {
      // Decoded as `pg` does, so what is created is what the tests connect to.
      const name = decodeURI(
        new URL(databaseOf(url, worker)).pathname.slice(1),
      );
      if (Buffer.byteLength(name) > MAX_NAME_BYTES)
        throw new Error(
          `Postgres allows a database name ${MAX_NAME_BYTES} bytes, and "${name}" is longer. Name a shorter one in TEST_DATABASE_URL.`,
        );
      return `"${name.replaceAll('"', '""')}"`;
    };
    const create = async (worker: number, from = '') => {
      await admin.query(
        `drop database if exists ${nameOf(worker)} with (force)`,
      );
      await admin.query(`create database ${nameOf(worker)}${from}`);
    };
    await create(1);
    await migrateTestDatabase(databaseOf(url, 1));
    for (const worker of workers.slice(1))
      await create(worker, ` template ${nameOf(1)}`);
    await prepareRest?.();
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}
