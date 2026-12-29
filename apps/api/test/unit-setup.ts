import type { TestProject } from 'vitest/node';

import { createWorkerDatabases, workersOf } from './worker-backends.js';

// Migrating up front means no integration spec depends on another having migrated first.
export default async function setup(project: TestProject) {
  const url = process.env.TEST_DATABASE_URL;
  if (url) return createWorkerDatabases(url, workersOf(project));
}
