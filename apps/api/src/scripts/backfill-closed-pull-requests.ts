/**
 * Repairs pull requests closed before Ghost kept the range a closed request is read from (PullRequestRangesService.repairClosed): one whose head reached its base through a merge commit becomes merged by it, any other is pinned to its branches as they stand, and a fast-forward is only reported. Safe beside a running API.
 * node dist/scripts/backfill-closed-pull-requests.js [--apply], after `nest build`
 */
import { schema, type Database } from '@ghost/db';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { and, eq, isNull } from 'drizzle-orm';

import { DATABASE, DatabaseModule } from '../database/database.module.js';
import { errorMessage } from '../lib/error-message.js';
import { PullRefsModule } from '../pull-refs/pull-refs.module.js';
import { S3Module } from '../s3/s3.module.js';
import { PullRequestRangesService } from '../services/pull-requests/pull-request-ranges.service.js';

const apply = process.argv.includes('--apply');

// Only what reading the logs needs, so the script opens no HTTP or SSH listener and starts no poller.
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    S3Module,
    PullRefsModule,
  ],
})
class BackfillModule {}

const app = await NestFactory.createApplicationContext(BackfillModule, {
  logger: ['warn', 'error'],
});
const db = app.get<Database>(DATABASE);
const ranges = app.get(PullRequestRangesService);

const closed = await db
  .select({ id: schema.pullRequest.id })
  .from(schema.pullRequest)
  .where(
    and(
      eq(schema.pullRequest.state, 'closed'),
      isNull(schema.pullRequest.mergeCommitSha),
      isNull(schema.pullRequest.closedBaseSha),
    ),
  );

const tally = new Map<string, number>();
let failed = 0;
for (const { id } of closed) {
  try {
    const result = await ranges.repairClosed(id, { apply });
    tally.set(result.outcome, (tally.get(result.outcome) ?? 0) + 1);
    console.log(`${result.outcome.padEnd(13)} ${id} ${JSON.stringify(result)}`);
  } catch (error) {
    failed++;
    console.error(`failed        ${id}: ${errorMessage(error)}`);
  }
}

console.log(
  `${closed.length} closed: ${[...tally].map(([outcome, count]) => `${count} ${outcome}`).join(', ') || 'nothing to do'}, ${failed} failed${apply ? '' : ' (dry run; --apply writes)'}`,
);
await app.close();
process.exitCode = failed ? 1 : 0;
