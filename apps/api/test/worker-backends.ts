import type { TestProject } from 'vitest/node';

import { createPool } from '@ghost/db';
import { migrateTestDatabase } from './migrate.js';

/** Each worker runs one file at a time against backends of its own, so files run side by side without seeing each other's rows, objects or counters. Workers count from 1. */
export const databaseOf = (url: string, worker: number) => {
  const own = new URL(url);
  own.pathname += `_w${worker}`;
  return own.toString();
};
export const bucketOf = (bucket: string, worker: number) =>
  `${bucket}-w${worker}`;
export const redisOf = (url: string, worker: number) => {
  const own = new URL(url);
  own.pathname = `/${worker - 1}`;
  return own.toString();
};

export const workersOf = (project: TestProject) =>
  Array.from(
    { length: project.vitest.config.maxWorkers },
    (_, index) => index + 1,
  );

/** Creates every worker's database afresh, migrated and with the built-in rows. The first is migrated and the rest are copies of it, which is far faster. */
export async function createWorkerDatabases(url: string, workers: number[]) {
  const admin = createPool({ connectionString: url });
  const nameOf = (worker: number) =>
    `"${new URL(databaseOf(url, worker)).pathname.slice(1)}"`;
  const create = async (worker: number, from = '') => {
    await admin.query(`drop database if exists ${nameOf(worker)} with (force)`);
    await admin.query(`create database ${nameOf(worker)}${from}`);
  };
  await create(1);
  await migrateTestDatabase(databaseOf(url, 1));
  for (const worker of workers.slice(1))
    await create(worker, ` template ${nameOf(1)}`);
  await admin.end();
}
