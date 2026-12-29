import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';

import { Redis } from 'ioredis';

import {
  DATABASE_URL,
  hasBackends,
  REDIS_URL,
  S3_ENDPOINT,
  s3Credentials,
} from './harness.js';
import {
  bucketOf,
  createWorkerDatabases,
  redisOf,
  workersOf,
} from './worker-backends.js';
import type { TestProject } from 'vitest/node';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export default async function setup(project: TestProject) {
  if (!hasBackends || !DATABASE_URL) return;

  const workers = workersOf(project);
  // Before anything is created or flushed, so a number past the last database stops the run first.
  const redisUrls = workers.map((worker) => redisOf(REDIS_URL!, worker));
  return createWorkerDatabases(DATABASE_URL, workers, () =>
    prepareRest(workers, redisUrls),
  );
}

/** The workers' buckets and Redis databases, and the gh suites' certificate. */
async function prepareRest(workers: number[], redisUrls: string[]) {
  // Not `auto`: RustFS rejects it as a bucket's location constraint, and us-east-1 sends none.
  const s3 = new S3Client({
    endpoint: S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: s3Credentials.S3_ACCESS_KEY_ID,
      secretAccessKey: s3Credentials.S3_SECRET_ACCESS_KEY,
    },
  });
  for (const [index, worker] of workers.entries()) {
    // Counters left by an earlier run would carry over into this one's windows.
    const redis = new Redis(redisUrls[index]);
    await redis.flushdb();
    await redis.quit();

    await s3
      .send(
        new CreateBucketCommand({
          Bucket: bucketOf(s3Credentials.S3_BUCKET, worker),
        }),
      )
      .catch((error: unknown) => {
        if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
      });
  }

  const host = process.env.GH_E2E_HOST;
  if (host) {
    const dir = path.resolve(import.meta.dirname, '../.gh-e2e');
    mkdirSync(dir, { recursive: true });
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        `/CN=${host}`,
        '-addext',
        // The IP lets supertest reach the same server at 127.0.0.1 while gh uses the host name.
        `subjectAltName=DNS:${host},IP:127.0.0.1`,
        '-keyout',
        path.join(dir, 'key.pem'),
        '-out',
        path.join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    );
  }
}
