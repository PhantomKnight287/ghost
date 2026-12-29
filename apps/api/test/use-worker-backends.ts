import { bucketOf, databaseOf, redisOf } from './worker-backends.js';

// Runs before each file is loaded, so everything the file reads from the environment is already its worker's own.
const worker = Number(process.env.VITEST_POOL_ID);
const { TEST_DATABASE_URL, TEST_REDIS_URL, TEST_S3_BUCKET } = process.env;
if (TEST_DATABASE_URL)
  process.env.TEST_DATABASE_URL = databaseOf(TEST_DATABASE_URL, worker);
if (TEST_REDIS_URL)
  process.env.TEST_REDIS_URL = redisOf(TEST_REDIS_URL, worker);
process.env.TEST_S3_BUCKET = bucketOf(TEST_S3_BUCKET ?? 'ghost-e2e', worker);
