/**
 * Builds a checkpoint for each repository that has gathered COMPACT_MIN_LAYERS layers since its last one, so an empty cache opens it without replaying them (0048). Safe beside a running API, and removes no history: it deletes only checkpoints that nothing uses any more.
 * --dry-run builds and checks each checkpoint but stores nothing. --revert takes the checkpoints away again, which code from before 0048 needs before it can read those repositories, forks of them included.
 * node dist/scripts/compact-repositories.js [--dry-run | --revert] [<owner>/<slug>], after `nest build`
 */
import { parseArgs } from 'node:util';

import { type Database, schema } from '@ghost/db';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { eq } from 'drizzle-orm';

import { DATABASE, DatabaseModule } from '../database/database.module.js';
import { errorMessage } from '../lib/error-message.js';
import { CheckpointTooLargeError } from '../lib/git/wal/wal.errors.js';
import { ownerNameOf } from '../lib/repositories/access/repository-access.js';
import { RepositoryCompactionService } from '../services/git/compaction/repository-compaction.service.js';
import { WalStoreService } from '../services/git/wal/wal-store.service.js';
import { S3Service } from '../services/s3/s3.service.js';

const DEFAULT_MIN_LAYERS = 20;

// Only what compaction needs, so the script opens no HTTP or SSH listener and starts no poller.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      expandVariables: true,
      envFilePath: ['.env.local', '.env', '../../.env'],
    }),
    DatabaseModule,
  ],
  providers: [RepositoryCompactionService, WalStoreService, S3Service],
})
class CompactModule {}

const { values, positionals } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    revert: { type: 'boolean', default: false },
  },
  allowPositionals: true,
});
const dryRun = values['dry-run'];
const only = positionals[0]?.toLowerCase();
if (positionals.length > 1 || (values.revert && dryRun)) {
  console.error(
    'Usage: compact-repositories [--dry-run | --revert] [<owner>/<slug>]',
  );
  process.exit(2);
}

const app = await NestFactory.createApplicationContext(CompactModule, {
  logger: ['warn', 'error'],
});
const db = app.get<Database>(DATABASE);
const compaction = app.get(RepositoryCompactionService);
const store = app.get(WalStoreService);
const minLayers = Number(
  app.get(ConfigService).get('COMPACT_MIN_LAYERS') || DEFAULT_MIN_LAYERS,
);
if (!Number.isSafeInteger(minLayers) || minLayers < 1) {
  console.error('COMPACT_MIN_LAYERS must be a whole number of 1 or more');
  process.exit(2);
}

const repositories = (
  await db
    .select({
      id: schema.repository.id,
      slug: schema.repository.slug,
      owner: ownerNameOf(schema.user, schema.organization),
    })
    .from(schema.repository)
    .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
    .leftJoin(
      schema.organization,
      eq(schema.organization.id, schema.repository.organizationId),
    )
).filter(
  ({ owner, slug }) => !only || `${owner}/${slug}`.toLowerCase() === only,
);
if (only && repositories.length === 0) {
  console.error(`There is no repository ${only}`);
  process.exitCode = 1;
}

let changed = 0;
let failed = 0;
// Before compacting, so a checkpoint replaced today is still there for a cache already opening from it. A deleted repository has no row, so a full run asks object storage.
let swept = 0;
if (!values.revert && !dryRun)
  for await (const id of only
    ? repositories.map(({ id }) => id)
    : store.repositoryIds())
    try {
      swept += await compaction.sweep(id);
    } catch (error) {
      failed++;
      console.error(`${id} was not swept: ${errorMessage(error)}`);
    }

for (const { id, slug, owner } of repositories) {
  const name = `${owner}/${slug} (${id})`;
  try {
    if (values.revert) {
      if (!(await compaction.revert(id))) continue;
      changed++;
      console.log(`${name} has no checkpoint any more`);
      continue;
    }
    const report = await compaction.compact(id, { minLayers, dryRun });
    if (!report) continue;
    changed++;
    console.log(
      `${name} ${dryRun ? 'would be compacted' : 'compacted'} through ${report.seq}: ${report.layers} layers of ${report.layerBytes} bytes in one pack of ${report.checkpointBytes}`,
    );
  } catch (error) {
    // Known to be out of reach, so not a failure to be told about every day.
    if (error instanceof CheckpointTooLargeError) {
      console.log(`${name} was skipped: ${error.message}`);
      continue;
    }
    failed++;
    console.error(`${name} was left as it was: ${errorMessage(error)}`);
  }
}

console.log(
  `${repositories.length} repositories checked, ${changed} ${values.revert ? 'reverted' : dryRun ? 'to compact' : 'compacted'}, ${swept} unused checkpoint files deleted, ${failed} failed`,
);
await app.close();
if (failed) process.exitCode = 1;
