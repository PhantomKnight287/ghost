import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Database } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { DATABASE } from '../../../database/database.module.js';
import { requestCheckSuites } from '../../../lib/checks/request-check-suites.js';
import { errorMessage } from '../../../lib/error-message.js';

import type { GitRequestBody } from '../../../lib/git/protocol/git-request-body.js';
import {
  directoryConflict,
  isWellFormedRef,
} from '../../../lib/git/refs/is-valid-ref-name.js';
import { createUlid } from '../../../lib/git/wal/ulid.js';
import {
  NonFastForwardError,
  RepositoryDeletedError,
  UnreplayableRefError,
  WalContentionError,
} from '../../../lib/git/wal/wal.errors.js';
import {
  applyTransitions,
  emptyIndex,
  type RefTransition,
  type WalIndex,
  ZERO_OID,
} from '../../../lib/git/wal/wal.types.js';
import { encodeEntryHeader } from '../../../lib/git/wal/wal-codec.js';
import {
  pushBytesTotal,
  pushesTotal,
  refUpdatesTotal,
} from '../../../lib/metrics.js';
import {
  RulesetVerdictRequiredError,
  RulesetViolationError,
} from '../../../lib/rulesets/rulesets.errors.js';
import type { RefWriter } from '../../../lib/rulesets/rulesets.types.js';
import { WalStoreService } from './wal-store.service.js';

const MAX_ATTEMPTS = 8;
const BASE_BACKOFF_MS = 50;
const MAX_BACKOFF_MS = 1000;

export interface CommitPushOptions {
  /** Preallocated by callers that durably track this write before committing it. */
  ulid?: string;
  repoId: string;
  transitions: RefTransition[];
  /** The whole request body; the packfile starts at `packOffset`. */
  body: GitRequestBody;
  packOffset: number;
  actor: RefWriter;
}

export interface CommitPushResult {
  seq: number;
  ulid: string;
}

@Injectable()
export class PushTransactionService {
  private readonly logger = new Logger(PushTransactionService.name);

  constructor(
    private readonly store: WalStoreService,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async commitPush({
    repoId,
    transitions,
    body,
    packOffset,
    actor,
    ulid = createUlid(),
  }: CommitPushOptions): Promise<CommitPushResult> {
    assertJudged(actor, transitions);
    const pushedBy = actor === 'system' ? null : actor.userId;
    for (const { ref, newOid } of transitions) {
      if (!newOid.equals(ZERO_OID) && !isWellFormedRef(ref)) {
        throw new UnreplayableRefError(ref, 'git refuses this name');
      }
    }
    const packSize = body.size - packOffset;
    const packHash = createHash('sha256');
    await pipeline(body.open(packOffset), packHash);
    const packSha = packHash.digest();

    // Durable before the loop: expensive, idempotent, and unaffected by ordering. A rejected push removes it again; one orphaned by a crash is garbage, never corruption.
    await this.store.putEntry(
      repoId,
      ulid,
      encodeEntryHeader({ ulid, createdAt: Date.now(), pushedBy, transitions }),
      body,
      packOffset,
    );

    let committed: CommitPushResult;
    try {
      committed = await this.commitIndex({
        repoId,
        transitions,
        ulid,
        packSha,
        packSize,
      });
    } catch (error) {
      // Only a verdict that the entry was not committed: a failed CAS request may still have landed, and deleting its entry would corrupt the log.
      if (
        error instanceof NonFastForwardError ||
        error instanceof UnreplayableRefError ||
        error instanceof WalContentionError ||
        error instanceof RepositoryDeletedError
      )
        await this.store.deleteEntry(repoId, ulid);
      throw error;
    }
    // Never rejects: the push has landed, and a missing suite must not fail it.
    requestCheckSuites(this.db, {
      repositoryId: repoId,
      transitions,
      actor,
    }).catch((error: unknown) =>
      this.logger.warn(
        `Check suites were not requested for ${repoId}: ${errorMessage(error)}`,
      ),
    );
    return committed;
  }

  private async commitIndex({
    repoId,
    transitions,
    ulid,
    packSha,
    packSize,
  }: {
    repoId: string;
    transitions: RefTransition[];
    ulid: string;
    packSha: Buffer;
    packSize: number;
  }): Promise<CommitPushResult> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const current = await this.store.readIndex(repoId);
      const index = current?.index ?? emptyIndex();

      if (index.layers.some((layer) => layer.ulid === ulid)) {
        return { seq: seqOfLayer(index, ulid), ulid };
      }

      this.assertFastForward(index, transitions);
      const refs = applyTransitions(index.refs, transitions);
      // Checked against the index this CAS replaces, never a cache: two pushes creating `a` and `a/b` each pass against a view that lacks the other.
      for (const { ref, newOid } of transitions) {
        const conflict = newOid.equals(ZERO_OID)
          ? null
          : directoryConflict(refs, ref);
        if (conflict) {
          throw new UnreplayableRefError(ref, `it conflicts with ${conflict}`);
        }
      }

      const next: WalIndex = {
        seq: index.seq + 1,
        compactedThroughSeq: index.compactedThroughSeq,
        refs,
        layers: [...index.layers, { ulid, packSha, size: packSize }],
        checkpoint: index.checkpoint,
        deleted: false,
      };

      if (await this.store.casIndex(repoId, next, current?.etag ?? null)) {
        pushesTotal.add(1);
        pushBytesTotal.add(packSize);
        refUpdatesTotal.add(transitions.length);
        return { seq: next.seq, ulid };
      }

      this.logger.debug(`CAS lost for ${repoId}, attempt ${attempt + 1}`);
      const ceiling = Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
      await sleep(Math.round(ceiling * (0.5 + Math.random())));
    }

    throw new WalContentionError(repoId);
  }

  private assertFastForward(index: WalIndex, transitions: RefTransition[]) {
    for (const transition of transitions) {
      const live = index.refs.get(transition.ref) ?? ZERO_OID;
      if (!live.equals(transition.oldOid)) {
        throw new NonFastForwardError(transition.ref);
      }
    }
  }
}

/** Refuses, before anything is stored, a user write whose verdict is missing, covers other transitions, or found violations. */
function assertJudged(
  actor: RefWriter | undefined,
  transitions: RefTransition[],
) {
  if (actor === 'system') return;
  if (!actor) throw new RulesetVerdictRequiredError('no actor');
  if (!actor.verdict)
    throw new RulesetVerdictRequiredError(`no verdict for ${actor.userId}`);
  const key = ({ ref, oldOid, newOid }: RefTransition) =>
    `${ref} ${oldOid.toString('hex')} ${newOid.toString('hex')}`;
  const judged = new Set(actor.verdict.transitions.map(key));
  const written = new Set(transitions.map(key));
  if (
    judged.size !== written.size ||
    [...written].some((transition) => !judged.has(transition))
  )
    throw new RulesetVerdictRequiredError(
      'the verdict covers other transitions',
    );
  if (actor.verdict.violations.length > 0)
    throw new RulesetViolationError(actor.verdict.violations);
}

function seqOfLayer(index: WalIndex, ulid: string) {
  return (
    index.compactedThroughSeq +
    index.layers.findIndex((layer) => layer.ulid === ulid) +
    1
  );
}
