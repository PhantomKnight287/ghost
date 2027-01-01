import path from 'node:path';
import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  count,
  eq,
  exists,
  type GetColumnData,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import type { Executor } from '../../lib/db/executor.js';
import { pgErrorCode } from '../../lib/db/pg-error-code.js';
import { lastBodyEditOf } from '../../lib/edits/body-edits.js';
import { recordEdit } from '../../lib/edits/record-edit.js';
import { publishEvent } from '../../lib/events/events.js';
import {
  countCommits,
  listCommitShas,
  listCommits,
  readCommit,
} from '../../lib/git/commits/list-commits.js';
import { CommitVerificationService } from '../../services/gpg/commit-verification.service.js';
import {
  alternatesEnv,
  diffBlobs,
  listDiffFiles,
  mergeBase,
  streamDiffPatch,
  streamFormatPatch,
} from '../../lib/git/diff/diff.js';
import { RepositoryMaterializerService } from '../../services/git/materializer/repository-materializer.service.js';
import { mergeTree } from '../../lib/git/merge/merge.js';
import {
  BRANCH_PREFIX,
  resolveCommit,
  toBranchRef,
} from '../../lib/git/tree/resolve-ref.js';
import { IssuesService } from '../issues/issues.service.js';
import {
  FileNotInPullRequestError,
  ReviewCommitNotInPullRequestError,
} from '../../lib/pull-requests/pull-requests.errors.js';
import { lockBaseBranch } from '../../lib/pull-requests/base-branch-lock.js';
import { viewedState } from '../../lib/pull-requests/viewed-state.js';
import { ViewedFilesService } from './viewed-files.service.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import {
  ownerNameOf,
  readableRepositoryIds,
  type Repository,
  type RepositoryOperation,
} from '../../lib/repositories/access/repository-access.js';
import { RulesetVerdictsService } from '../../services/rulesets/ruleset-verdicts.service.js';
import { requiredContexts } from '../../lib/rulesets/evaluate-rulesets.js';
import type { Ruleset } from '../../lib/rulesets/rulesets.types.js';
import { MergeBuilderService } from '../../services/pull-requests/merge-builder.service.js';
import { PullRefsService } from '../../services/git/pull-refs/pull-refs.service.js';
import { PullRequestPushesService } from '../../services/pull-requests/pull-request-pushes.service.js';
import { PullRequestRangesService } from '../../services/pull-requests/pull-request-ranges.service.js';
import {
  commitsAdded,
  recordCommitEvents,
} from '../../lib/pull-requests/commit-events.js';
import { pendingReviewRequestFor } from '../../lib/pull-requests/review-requested.js';
import {
  outdatedThreads,
  type ThreadAnchor,
} from '../../lib/pull-requests/outdated-threads.js';
import { threadLines } from '../../lib/pull-requests/thread-lines.js';
import { pullMergeRef } from '../../lib/git/refs/pull-refs.js';
import type { RefTransition } from '../../lib/git/wal/wal.types.js';
import { UsersService } from '../../services/users/users.service.js';
import { keyset } from '../../lib/db/keyset.js';
import {
  BranchNotFoundError,
  CommitNotFoundError,
  RepositoryNotFoundError,
} from '../../lib/repositories/repositories.errors.js';
import { AuthenticationRequiredError } from '../../lib/repositories/access/repository-access.errors.js';
import {
  CreatePullRequestRequestDTO,
  UpdatePullRequestRequestDTO,
} from './dto/create-pull-request.dto.js';
import {
  GetPullRequestsQueryDTO,
  GetReviewRequestsQueryDTO,
} from './dto/pull-request.dto.js';
import {
  MERGE_METHODS,
  type MergeMethod,
} from './dto/pull-request-changes.dto.js';
import {
  BaseIsHeadError,
  PullRequestAlreadyOpenError,
  PullRequestHeadDeletedError,
  PullRequestMovedError,
  PullRequestNotFoundError,
  PullRequestNotOpenError,
  SameBranchPullRequestError,
  UnrelatedHistoriesError,
  UnrelatedRepositoriesError,
} from '../../lib/pull-requests/pull-requests.errors.js';
import { StacksService } from './stacks.service.js';
import { StackedBaseChangeError } from '../../lib/pull-requests/stacks.errors.js';
import { CommitChecksService } from '../checks/commit-checks.service.js';
import type { AuthorizedRepository } from '../../lib/repositories/access/repository-access.js';
import {
  latestVerdicts,
  reviewStandsAt,
} from '../../lib/pull-requests/review-verdicts.js';
import { threadSortKeys } from '../../lib/issues/thread-sort.js';
import { canEditThread } from '../../lib/issues/can-edit-thread.js';
import { sameName } from '../../lib/db/sql.js';

// Number, title, body and author live on the issue a request is attached to.
const pullRequestColumns = {
  id: schema.pullRequest.id,
  issueId: schema.pullRequest.issueId,
  number: schema.issue.number,
  title: schema.issue.title,
  body: schema.issue.body,
  authorId: schema.issue.authorId,
  state: schema.pullRequest.state,
  draft: schema.pullRequest.draft,
  baseRepositoryId: schema.pullRequest.baseRepositoryId,
  baseRef: schema.pullRequest.baseRef,
  headRepositoryId: schema.pullRequest.headRepositoryId,
  headRef: schema.pullRequest.headRef,
  headSha: schema.pullRequest.headSha,
  headPushedById: schema.pullRequest.headPushedById,
  headPushedSha: schema.pullRequest.headPushedSha,
  mergeCommitSha: schema.pullRequest.mergeCommitSha,
  closedBaseSha: schema.pullRequest.closedBaseSha,
  pullRefsBlocked: schema.pullRequest.pullRefsBlocked,
  createdAt: schema.issue.createdAt,
  updatedAt: schema.issue.updatedAt,
  commentCount: schema.issue.commentCount,
};

const DEFAULT_PAGE_SIZE = 20;

type PullRequest = {
  [Key in keyof typeof pullRequestColumns]: GetColumnData<
    (typeof pullRequestColumns)[Key]
  >;
};

@Injectable()
export class PullRequestsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly users: UsersService,
    private readonly access: RepositoryAccessService,
    private readonly materializer: RepositoryMaterializerService,
    private readonly verification: CommitVerificationService,
    private readonly issues: IssuesService,
    private readonly viewedFiles: ViewedFilesService,
    private readonly pullRefs: PullRefsService,
    private readonly pullRequestPushes: PullRequestPushesService,
    private readonly ranges: PullRequestRangesService,
    private readonly commitChecks: CommitChecksService,
    private readonly verdicts: RulesetVerdictsService,
    private readonly mergeBuilder: MergeBuilderService,
    private readonly stacks: StacksService,
  ) {}

  async createPullRequest({
    username,
    repo,
    requesterId,
    body,
  }: {
    username: string;
    repo: string;
    requesterId: string;
    body: CreatePullRequestRequestDTO;
  }) {
    const {
      base,
      head,
      headRef,
      baseSha,
      to: headSha,
      range,
    } = await this.openComparison({
      username,
      repo,
      requesterId,
      base: body.base,
      head: body.head,
    });
    if (head.id === base.id && headRef === body.base) {
      throw new SameBranchPullRequestError();
    }
    const { gitDir: baseDirectory, alternates } = range;

    await this.refuseDuplicate(this.db, {
      baseRepositoryId: base.id,
      baseRef: body.base,
      headRepositoryId: head.id,
      headRef,
    });

    const commits = await commitsAdded({
      gitDir: baseDirectory,
      alternates,
      tip: headSha,
      exclude: [baseSha],
    });

    const issue = await this.issues.open(
      {
        repository: base,
        title: body.title,
        body: body.body ?? null,
        authorId: requesterId,
        isPullRequest: true,
      },
      async (tx, row) => {
        await tx.insert(schema.pullRequest).values({
          issueId: row.id,
          baseRepositoryId: base.id,
          baseRef: body.base,
          headRepositoryId: head.id,
          headRef,
          headSha,
          // Who pushed the branch before the request existed is unknown, so the opener stands in.
          headPushedById: requesterId,
          headPushedSha: headSha,
          draft: body.draft ?? false,
        });
        await recordCommitEvents(tx, {
          issueId: row.id,
          actorId: requesterId,
          commits,
        });
      },
    );

    const { pullRequest } = await this.load({
      username,
      repo,
      number: issue.number,
      requesterId,
    });
    this.pullRefs.syncInBackground(pullRequest.id);
    return this.expandPullRequest(pullRequest);
  }

  /** The files a request would carry, before one is opened. */
  async compare(params: CompareParams) {
    const { from, to, range } = await this.openComparison(params);
    return { from, to, files: await listDiffFiles(range) };
  }

  /** One file of that same diff, or all of it when no path is given. */
  async compareStreamPatch(params: CompareParams & { path?: string }) {
    const { range } = await this.openComparison(params);
    return streamDiffPatch({ ...range, path: params.path });
  }

  private async openComparison({
    username,
    repo,
    requesterId,
    base: baseRef,
    head: headSpec,
  }: CompareParams) {
    const base = await this.access.authorize({ username, repo, requesterId });
    const head = await this.resolveHead(base, headSpec, requesterId);
    const headRef = headSpec.includes(':')
      ? headSpec.slice(headSpec.indexOf(':') + 1)
      : headSpec;

    const [baseDirectory, headDirectory] = await Promise.all([
      this.materializer.open(base),
      this.materializer.open(head),
    ]);
    const alternates = head.id === base.id ? [] : [headDirectory];

    const baseSha = await this.resolveBranch(baseDirectory, baseRef);
    const headSha = await this.resolveBranch(headDirectory, headRef);
    const from = await mergeBase({
      gitDir: baseDirectory,
      alternates,
      a: baseSha,
      b: headSha,
    });
    if (!from) throw new UnrelatedHistoriesError();

    return {
      base,
      head,
      headRef,
      baseSha,
      from,
      to: headSha,
      range: { gitDir: baseDirectory, alternates, from, to: headSha },
    };
  }

  async getPullRequests({
    username,
    repo,
    requesterId,
    query,
  }: {
    username: string;
    repo: string;
    requesterId?: string;
    query: GetPullRequestsQueryDTO;
  }) {
    const base = await this.access.authorize({ username, repo, requesterId });
    const reviewer = query.reviewRequested
      ? query.reviewRequested === '@me'
        ? (requesterId ?? null)
        : await this.users.findUserId(query.reviewRequested)
      : undefined;
    const filter = await this.issues.threadFilter(
      (column) => eq(column, base.id),
      query,
      requesterId,
    );
    // A reviewer who does not exist, or `@me` signed out, has no review requests.
    if (reviewer === null || !filter) {
      return {
        pullRequests: [],
        total: 0,
        openCount: 0,
        closedCount: 0,
        mergedCount: 0,
        nextCursor: null,
        hasMore: false,
      };
    }
    return this.listPullRequests(
      query,
      and(
        eq(schema.pullRequest.baseRepositoryId, base.id),
        reviewer ? exists(this.pendingReviewRequests(reviewer)) : undefined,
        query.review ? reviewStandsAt(this.db, query.review) : undefined,
        filter.where,
      ),
    );
  }

  /** Open pull requests asking the viewer for a review, directly or through a team, in every repository the viewer can read. */
  getReviewRequests({
    requesterId,
    query,
  }: {
    requesterId: string;
    query: GetReviewRequestsQueryDTO;
  }) {
    const viewer = { userId: requesterId };
    return this.listPullRequests(
      { ...query, state: 'open' },
      and(
        exists(this.pendingReviewRequests(requesterId)),
        inArray(
          schema.pullRequest.baseRepositoryId,
          readableRepositoryIds(this.db, viewer),
        ),
      ),
    );
  }

  /** Pending requests for the pull request in the outer query asking `userId`, directly or through a team. */
  private pendingReviewRequests(userId: string) {
    return this.db
      .select({ id: schema.pullRequestReviewRequest.id })
      .from(schema.pullRequestReviewRequest)
      .where(
        and(
          eq(
            schema.pullRequestReviewRequest.pullRequestId,
            schema.pullRequest.id,
          ),
          pendingReviewRequestFor(this.db, { userId, direct: false }),
        ),
      );
  }

  private async listPullRequests(
    query: Pick<
      GetPullRequestsQueryDTO,
      'state' | 'includeMerged' | 'sort' | 'direction' | 'cursor' | 'limit'
    >,
    where: SQL | undefined,
  ) {
    const list = keyset({
      cursor: query.cursor,
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      direction: query.direction,
      keys: threadSortKeys(query.sort ?? 'created', schema.pullRequest.id),
    });

    const state = query.state ?? 'open';
    const withMerged = state === 'closed' && query.includeMerged;
    const rows = await this.db
      .select(pullRequestColumns)
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .where(
        and(
          where,
          state === 'all'
            ? undefined
            : inArray(
                schema.pullRequest.state,
                withMerged ? ['closed', 'merged'] : [state],
              ),
          list.where,
        ),
      )
      .orderBy(...list.orderBy)
      .limit(list.limit);

    const { page, hasMore, nextCursor } = list.page(rows);

    const counted = await this.db
      .select({ state: schema.pullRequest.state, total: count() })
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .where(where)
      .groupBy(schema.pullRequest.state);
    const counts = { open: 0, closed: 0, merged: 0 };
    for (const row of counted) counts[row.state] = row.total;
    const closedCount = counts.closed + counts.merged;

    return {
      pullRequests: await this.expandPullRequests(page),
      total:
        state === 'all'
          ? counts.open + closedCount
          : withMerged
            ? closedCount
            : counts[state],
      openCount: counts.open,
      closedCount,
      mergedCount: counts.merged,
      nextCursor,
      hasMore,
    };
  }

  async getPullRequest(params: PullRequestRef) {
    const { pullRequest, ...git } = await this.open(params);
    const checks = await this.commitChecks.checksFor(
      await this.statusRepositoryIds(pullRequest, git.base, params.requesterId),
      [git.headSha],
    );
    const files = git.mergeBase
      ? await listDiffFiles({
          gitDir: git.baseDirectory,
          alternates: git.alternates,
          from: git.mergeBase,
          to: git.headSha,
        })
      : [];

    const merge =
      pullRequest.state === 'open' &&
      git.mergeBase !== null &&
      git.mergeBase !== git.headSha
        ? await mergeTree({
            gitDir: git.baseDirectory,
            alternates: git.alternates,
            base: git.baseSha,
            head: git.headSha,
          })
        : null;
    const [edits] = await this.db
      .select({ lastEdit: lastBodyEditOf('issue', schema.issue.id) })
      .from(schema.issue)
      .where(eq(schema.issue.id, pullRequest.issueId));

    return {
      ...(await this.expandPullRequest(pullRequest)),
      issueId: pullRequest.issueId,
      lastEdit: edits?.lastEdit ?? null,
      // The stored head is only refreshed on merge; an open request's diff, and whether a line comment is outdated, go by the branch as it stands.
      headSha: git.headSha,
      mergeBase: git.mergeBase,
      commitCount: git.mergeBase
        ? await countCommits({
            gitDir: git.baseDirectory,
            env: git.env,
            range: `${git.mergeBase}..${git.headSha}`,
          })
        : 0,
      changedFiles: files.length,
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0),
      mergeable: !pullRequest.draft && merge !== null && merge.clean,
      viewerCanEdit: canEditThread(
        pullRequest.authorId,
        params.requesterId,
        git.base.viewerRole,
      ),
      conflicts: merge?.conflicts ?? [],
      pullRefsBlocked: pullRequest.pullRefsBlocked,
      squash: merge
        ? await this.mergeBuilder.squashMessage({ ...git, pullRequest })
        : null,
      reviewers: await this.reviewers(pullRequest.id),
      checks: checks.get(git.headSha) ?? null,
    };
  }

  /** The reviewers whose verdict stands. */
  private reviewers(pullRequestId: string) {
    const latest = latestVerdicts(this.db, pullRequestId);
    return this.db
      .select({
        username: sql<string>`coalesce(${schema.user.username}, '')`,
        name: schema.user.name,
        image: schema.user.image,
        state: latest.state,
      })
      .from(latest)
      .innerJoin(schema.user, eq(schema.user.id, latest.authorId))
      .where(isNull(latest.dismissalMessage))
      .orderBy(latest.authorId);
  }

  /** Newest first, paged by `cursor`; with `oldestFirst`, the oldest `limit` commits, oldest first, as GitHub lists a pull request's. */
  async getCommits(
    params: PullRequestRef & {
      limit?: number;
      cursor?: string;
      oldestFirst?: boolean;
    },
  ) {
    const git = await this.open(params);
    if (!git.mergeBase) return { commits: [], total: 0, nextCursor: null };

    const limit = params.limit ?? DEFAULT_PAGE_SIZE;
    const total = await countCommits({
      gitDir: git.baseDirectory,
      env: git.env,
      range: `${git.mergeBase}..${git.headSha}`,
    });
    const listed = await listCommits({
      gitDir: git.baseDirectory,
      env: git.env,
      ref: `${git.mergeBase}..${params.cursor ?? git.headSha}`,
      limit,
      skip: params.oldestFirst ? Math.max(0, total - limit) : undefined,
    });
    const commits = params.oldestFirst
      ? listed.commits.toReversed()
      : listed.commits;
    const nextCursor = params.oldestFirst ? null : listed.nextCursor;

    // A fork's commits live in the other repository's objects, which is why the lending env has to come along for the signatures to be readable.
    const [verdicts, checks] = await Promise.all([
      this.verification.verifyCommits({
        gitDir: git.baseDirectory,
        env: git.env,
        commits,
      }),
      this.statusRepositoryIds(
        git.pullRequest,
        git.base,
        params.requesterId,
      ).then((repositoryIds) =>
        this.commitChecks.checksFor(
          repositoryIds,
          commits.map((commit) => commit.sha),
        ),
      ),
    ]);

    return {
      commits: commits.map((commit) => ({
        ...commit,
        verification: verdicts.get(commit.sha) ?? null,
        checks: checks.get(commit.sha) ?? null,
      })),
      total,
      nextCursor,
    };
  }

  /** Where `sha` falls among the commits the pull request adds, in the order getCommits lists them. */
  async locateCommit(params: PullRequestRef & { sha: string }) {
    const git = await this.open(params);
    const shas = git.mergeBase
      ? await listCommitShas({
          gitDir: git.baseDirectory,
          env: git.env,
          range: `${git.mergeBase}..${git.headSha}`,
        })
      : [];
    const index = shas.indexOf(params.sha);
    if (index === -1) throw new CommitNotFoundError(params.sha);
    return {
      position: shas.length - index,
      total: shas.length,
      previousSha: shas[index + 1] ?? null,
      nextSha: shas[index - 1] ?? null,
    };
  }

  async getFiles(params: PullRequestRef) {
    const git = await this.open(params);
    if (!git.mergeBase) {
      return { from: git.baseSha, to: git.headSha, files: [] };
    }

    const range = {
      gitDir: git.baseDirectory,
      alternates: git.alternates,
      from: git.mergeBase,
      to: git.headSha,
    };
    const [files, blobs, marks] = await Promise.all([
      listDiffFiles(range),
      diffBlobs(range),
      params.requesterId
        ? this.viewedFiles.marks(git.pullRequest.id, params.requesterId)
        : new Map<string, string>(),
    ]);

    return {
      from: git.mergeBase,
      to: git.headSha,
      files: files.map((file) => {
        const current = blobs.get(file.path)!;
        return {
          ...file,
          blobs: current,
          viewerViewedState: viewedState(marks.get(file.path), current),
        };
      }),
    };
  }

  /** Where the request's threads, of those the requester can see, stand now: the line each still sits on in the diff shown, and which of them a push has left without one. The diff is the request's own, or that of its commit `commit`. */
  async getOutdatedThreads(params: PullRequestRef & { commit?: string }) {
    const git = await this.open(params).catch(async (error: unknown) => {
      // A closed request can lose its base branch; its threads then have no diff left to sit in and read as its last head left them.
      if (!(error instanceof BranchNotFoundError)) throw error;
      const { pullRequest, base } = await this.load(params);
      if (pullRequest.state === 'open' || error.branch !== pullRequest.baseRef)
        throw error;
      return this.openDeleted(pullRequest, base);
    });
    const comment = schema.pullRequestReviewComment;
    const threads = await this.db
      .select({
        id: comment.id,
        path: comment.path,
        side: comment.side,
        line: comment.line,
        commitSha: comment.commitSha,
        baseSha: comment.baseSha,
      })
      .from(comment)
      .innerJoin(
        schema.pullRequestReview,
        eq(schema.pullRequestReview.id, comment.reviewId),
      )
      .where(
        and(
          eq(comment.pullRequestId, git.pullRequest.id),
          isNull(comment.inReplyToId),
          or(
            isNotNull(schema.pullRequestReview.submittedAt),
            params.requesterId
              ? eq(comment.authorId, params.requesterId)
              : undefined,
          ),
        ),
      );
    const request = {
      from: git.mergeBase ?? git.baseSha,
      to: git.headSha,
    };
    const shown = params.commit
      ? await this.commitRange(git, params.commit)
      : request;
    const store = { gitDir: git.baseDirectory, alternates: git.alternates };
    const [changed, onRequest, onCommit] = await Promise.all([
      this.outdatedOf(git, threads),
      threadLines({ ...store, ...request, threads }),
      params.commit ? threadLines({ ...store, ...shown, threads }) : null,
    ]);
    return {
      ...shown,
      ids: [...changed].filter((id) => !onRequest.has(id)),
      lines: [...(onCommit ?? onRequest)].map(([id, line]) => ({
        id,
        line,
        fileChanged: changed.has(id),
      })),
    };
  }

  /** A commit of the request and its first parent, the diff its own page shows. A commit the head does not reach, or that the base already had, is refused, and so is a root, which has no parent to be read against. */
  async commitRange(
    git: {
      baseDirectory: string;
      alternates: string[];
      baseSha: string;
      headSha: string;
    },
    sha: string,
  ) {
    const store = { gitDir: git.baseDirectory, alternates: git.alternates };
    const [reached, shared, from] = await Promise.all([
      mergeBase({ ...store, a: sha, b: git.headSha }),
      mergeBase({ ...store, a: sha, b: git.baseSha }),
      resolveCommit(
        git.baseDirectory,
        `${sha}^1`,
        alternatesEnv(git.alternates),
      ),
    ]);
    if (reached !== sha || shared === sha || !from)
      throw new ReviewCommitNotInPullRequestError(sha);
    return { from, to: sha };
  }

  /** Which of `threads` the head has moved past: one rule for the conversation, the diff, and whether a suggestion still applies. */
  outdatedOf(
    git: {
      baseDirectory: string;
      alternates: string[];
      baseSha: string;
      mergeBase: string | null;
      headSha: string;
    },
    threads: ThreadAnchor[],
  ) {
    return outdatedThreads({
      gitDir: git.baseDirectory,
      alternates: git.alternates,
      baseSha: git.baseSha,
      mergeBase: git.mergeBase,
      headSha: git.headSha,
      threads,
    });
  }

  async markFileViewed(
    ref: PullRequestRef & { requesterId: string },
    filePath: string,
    blobs?: string,
  ) {
    const { pullRequestId, current } = await this.currentBlobs(ref, filePath);
    await this.viewedFiles.mark({
      pullRequestId,
      userId: ref.requesterId,
      path: filePath,
      blobs: blobs ?? current,
    });
  }

  async unmarkFileViewed(
    ref: PullRequestRef & { requesterId: string },
    filePath: string,
  ) {
    const { pullRequestId } = await this.currentBlobs(ref, filePath);
    await this.viewedFiles.unmark({
      pullRequestId,
      userId: ref.requesterId,
      path: filePath,
    });
  }

  private async currentBlobs(ref: PullRequestRef, filePath: string) {
    const git = await this.open(ref);
    const blobs = git.mergeBase
      ? await diffBlobs({
          gitDir: git.baseDirectory,
          alternates: git.alternates,
          from: git.mergeBase,
          to: git.headSha,
        })
      : new Map<string, string>();
    const current = blobs.get(filePath);
    if (current === undefined) throw new FileNotInPullRequestError(filePath);
    return { pullRequestId: git.pullRequest.id, current };
  }

  /** The diff, or with `mailbox` one patch per commit as `git am` reads it; `path` narrows the diff only. `from` and `to` pin the range the caller expects. */
  async streamPatch(
    params: PullRequestRef & {
      path?: string;
      mailbox?: boolean;
      ignoreWhitespace?: boolean;
      from?: string;
      to?: string;
    },
  ) {
    const git = await this.open(params);
    if (git.headDeleted) throw new PullRequestHeadDeletedError();
    if (
      (params.from && params.from !== (git.mergeBase ?? git.baseSha)) ||
      (params.to && params.to !== git.headSha)
    )
      throw new PullRequestMovedError();
    if (params.mailbox)
      return streamFormatPatch({
        gitDir: git.baseDirectory,
        alternates: git.alternates,
        from: git.mergeBase ?? git.baseSha,
        to: git.headSha,
      });
    return streamDiffPatch({
      gitDir: git.baseDirectory,
      alternates: git.alternates,
      from: git.mergeBase ?? git.baseSha,
      to: git.headSha,
      path: params.path,
      ignoreWhitespace: params.ignoreWhitespace,
    });
  }

  /** What stands between the viewer and merging with `method`: what they cannot bypass, what they may, and the methods the rulesets allow. */
  async mergeRequirements(
    params: PullRequestRef & {
      method?: MergeMethod;
      /** The repository's active rulesets, when the caller already loaded them. */
      rulesets?: Ruleset[];
    },
  ) {
    const { pullRequest, base } = await this.load(params);
    if (pullRequest.state !== 'open') {
      throw new PullRequestNotOpenError(pullRequest.state);
    }
    // Checked before opening anything, so a repository without rulesets runs no git command here.
    const rulesets = params.rulesets ?? (await this.verdicts.active(base.id));
    if (rulesets.length === 0) {
      return {
        violations: [],
        bypassed: [],
        allowedMethods: [...MERGE_METHODS],
        reviewsRequired: false,
        requiredContexts: [],
      };
    }
    const git = await this.openLive(
      pullRequest,
      base,
      pullRequest.headRepositoryId!,
    );
    const { verdict, allowedMethods, reviewsRequired } =
      await this.mergeBuilder.judge(git, {
        requesterId: params.requesterId ?? null,
        method: params.method,
        // Nothing is merged yet; the rules only ask whether the base moves.
        mergeCommitSha: git.headSha,
        rulesets,
      });
    return {
      violations: verdict.violations,
      bypassed: verdict.bypassed,
      allowedMethods,
      reviewsRequired,
      requiredContexts: requiredContexts(
        rulesets,
        `refs/heads/${pullRequest.baseRef}`,
        await this.verdicts.defaultBranchOf(base, git.baseDirectory),
      ),
    };
  }

  /** The bookkeeping after the API itself pushed to a branch: merges and applied suggestions. */
  async afterPush(push: {
    repositoryId: string;
    transitions: RefTransition[];
    pushedBy: string;
  }) {
    await this.pullRefs.syncAfterPush(push);
    await this.pullRequestPushes.recordPush(push);
    await this.db
      .update(schema.repository)
      .set({ lastPushedAt: new Date() })
      .where(eq(schema.repository.id, push.repositoryId));
  }

  async updatePullRequest(
    params: PullRequestRef & {
      requesterId: string;
      body: UpdatePullRequestRequestDTO;
    },
  ) {
    const { pullRequest } = await this.load(params);
    const { base, ...edits } = params.body;
    const { write } = await this.issues.editIssue({ ...params, body: edits });
    if (base !== undefined && base !== pullRequest.baseRef)
      await this.changeBase({ ...params, base, write });
    else if (write) await this.db.transaction(write);
    return this.expandPullRequest((await this.load(params)).pullRequest);
  }

  /** Retargets an open request at another branch of its base repository, named as a branch or by its full ref; a stacked one moves only with its stack. `write`, an edit of the request's issue, commits with the retarget or not at all. */
  async changeBase(
    params: PullRequestRef & {
      requesterId: string;
      base: string;
      write?:
        | ((
            tx: Executor,
            baseRef?: { from: string; to: string },
          ) => Promise<unknown>)
        | null;
    },
  ) {
    const { pullRequest, base } = await this.load(params);
    if (pullRequest.authorId !== params.requesterId) {
      await this.access.authorize({ ...params, operation: 'write' });
    }
    // One name is stored, compared and recorded, whichever form the caller sent; pull refs and merges read it as a branch.
    const branch = params.base.startsWith(BRANCH_PREFIX)
      ? params.base.slice(BRANCH_PREFIX.length)
      : params.base;
    if (branch.startsWith('refs/')) throw new BranchNotFoundError(params.base);
    if (
      pullRequest.headRepositoryId === base.id &&
      pullRequest.headRef === branch
    )
      throw new BaseIsHeadError();

    const branches = {
      baseRepositoryId: base.id,
      baseRef: branch,
      headRepositoryId: pullRequest.headRepositoryId!,
      headRef: pullRequest.headRef,
    };
    const changing = this.db.transaction(async (tx) => {
      // Checked under the lock a push deleting the branch records its closes under, so either that sees this request on the branch or this sees the branch gone.
      await lockBaseBranch(tx, base.id, branch);
      if (!(await this.branchTip(base.id, branch, tx)))
        throw new BranchNotFoundError(branch);
      // issue before request, as closing, merging and reopening take them; stacking locks the request's row too, so it is read only once the lock is held. No key update: rows naming the issue can still be added meanwhile.
      await tx
        .select({ id: schema.issue.id })
        .from(schema.issue)
        .where(eq(schema.issue.id, pullRequest.issueId))
        .for('no key update');
      await tx
        .select({ id: schema.pullRequest.id })
        .from(schema.pullRequest)
        .where(eq(schema.pullRequest.id, pullRequest.id))
        .for('update');
      const [current] = await tx
        .select({
          state: schema.pullRequest.state,
          baseRef: schema.pullRequest.baseRef,
          stacked: exists(
            tx
              .select({ id: schema.pullRequestStackEntry.pullRequestId })
              .from(schema.pullRequestStackEntry)
              .where(
                eq(schema.pullRequestStackEntry.pullRequestId, pullRequest.id),
              ),
          ).mapWith(Boolean),
        })
        .from(schema.pullRequest)
        .where(eq(schema.pullRequest.id, pullRequest.id));
      // Already there, by this name or a concurrent change to the same base; otherwise the duplicate check would find this request itself.
      if (current!.baseRef === branch) {
        await params.write?.(tx);
        return false;
      }
      if (current!.stacked) throw new StackedBaseChangeError();
      if (current!.state !== 'open')
        throw new PullRequestNotOpenError(current!.state);
      await this.refuseDuplicate(tx, branches);
      await tx
        .update(schema.pullRequest)
        .set({ baseRef: branch })
        .where(eq(schema.pullRequest.id, pullRequest.id));
      await tx.insert(schema.issueEvent).values({
        issueId: pullRequest.issueId,
        actorId: params.requesterId,
        type: 'base_ref_changed',
        details: { from: current!.baseRef, to: branch },
      });
      // One issue.edited for the retarget and the edits sent with it.
      const baseRef = { from: current!.baseRef, to: branch };
      if (params.write) await params.write(tx, baseRef);
      else {
        const changes = await recordEdit(tx, {
          repositoryId: base.id,
          targetType: 'issue',
          targetId: pullRequest.issueId,
          editorId: params.requesterId,
          before: { base: baseRef.from },
          after: { base: baseRef.to },
        });
        await publishEvent(tx, {
          type: 'issue.edited',
          repositoryId: base.id,
          actorId: params.requesterId,
          payload: { issueId: pullRequest.issueId, changes: changes! },
        });
      }
      return true;
    });
    const changed = await changing.catch(async (error: unknown) => {
      // A request opened on these branches since the check trips pull_request_open_branch_idx; drizzle wraps the driver's error as its cause.
      if (pgErrorCode(error) === '23505')
        await this.refuseDuplicate(this.db, branches);
      throw error;
    });
    // The diff, commits, mergeability and threads are recomputed against the new base, as after a push.
    if (changed) this.pullRefs.syncInBackground(pullRequest.id);
  }

  /** PullRequestAlreadyOpenError when an open request already compares these branches. */
  private async refuseDuplicate(
    executor: Executor,
    branches: {
      baseRepositoryId: string;
      baseRef: string;
      headRepositoryId: string;
      headRef: string;
    },
  ) {
    const [open] = await executor
      .select({ number: schema.issue.number })
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .where(
        and(
          eq(schema.pullRequest.baseRepositoryId, branches.baseRepositoryId),
          eq(schema.pullRequest.baseRef, branches.baseRef),
          eq(schema.pullRequest.headRepositoryId, branches.headRepositoryId),
          eq(schema.pullRequest.headRef, branches.headRef),
          eq(schema.pullRequest.state, 'open'),
        ),
      );
    if (open) throw new PullRequestAlreadyOpenError(open.number);
  }

  async closePullRequest(params: PullRequestRef & { requesterId: string }) {
    const { pullRequest } = await this.load(params);
    if (pullRequest.state !== 'open') {
      throw new PullRequestNotOpenError(pullRequest.state);
    }

    await this.issues.closeIssue(params);
    return this.expandPullRequest((await this.load(params)).pullRequest);
  }

  /** Reopens a closed request while its head branch still exists, as GitHub does; a merged one stays merged. */
  async reopenPullRequest(params: PullRequestRef & { requesterId: string }) {
    const { pullRequest } = await this.load(params);
    if (pullRequest.state !== 'closed') {
      throw new PullRequestNotOpenError(pullRequest.state);
    }
    if (!pullRequest.headRepositoryId) throw new PullRequestHeadDeletedError();
    if (
      !(await this.branchTip(pullRequest.headRepositoryId, pullRequest.headRef))
    )
      throw new BranchNotFoundError(pullRequest.headRef);

    await this.issues.reopenIssue(params, async (tx) => {
      await this.refuseDuplicate(tx, {
        baseRepositoryId: pullRequest.baseRepositoryId,
        baseRef: pullRequest.baseRef,
        headRepositoryId: pullRequest.headRepositoryId!,
        headRef: pullRequest.headRef,
      });
      // issue before request, as the closed-request backfill locks them, so the two cannot deadlock
      await tx
        .select({ id: schema.issue.id })
        .from(schema.issue)
        .where(eq(schema.issue.id, pullRequest.issueId))
        .for('update');
      const [current] = await tx
        .select({ state: schema.pullRequest.state })
        .from(schema.pullRequest)
        .where(eq(schema.pullRequest.id, pullRequest.id))
        .for('update');
      // the backfill may have found it merged since it was read
      if (current?.state !== 'closed')
        throw new PullRequestNotOpenError(current?.state ?? 'closed');
      await tx
        .update(schema.pullRequest)
        // open again, it follows its branches rather than the range it closed on
        .set({ state: 'open', closedBaseSha: null })
        .where(eq(schema.pullRequest.id, pullRequest.id));
    });
    // Closing stopped the pull refs following the branches; they pick up again from here.
    this.pullRefs.syncInBackground(pullRequest.id);
    return this.expandPullRequest((await this.load(params)).pullRequest);
  }

  /** One commit of the request by sha: from the base, whose pull refs hold the head's commits, or else from the head. Null when neither has it. */
  async readCommit(params: PullRequestRef, sha: string) {
    const { pullRequest, base } = await this.load(params);
    const fromBase = await readCommit({
      gitDir: await this.materializer.open(base),
      sha,
    });
    if (
      fromBase ||
      !pullRequest.headRepositoryId ||
      pullRequest.headRepositoryId === base.id
    )
      return fromBase;
    const head = await this.readableHead(
      pullRequest.headRepositoryId,
      params.requesterId,
    );
    return head
      ? readCommit({ gitDir: await this.materializer.open(head), sha })
      : null;
  }

  /** A head in another repository, or null when the requester cannot read it or it is gone. */
  private readableHead(headRepositoryId: string, requesterId?: string) {
    return this.access
      .authorizeById({ repositoryId: headRepositoryId, requesterId })
      .catch((error: unknown) => {
        if (
          error instanceof RepositoryNotFoundError ||
          error instanceof AuthenticationRequiredError
        )
          return null;
        throw error;
      });
  }

  /** Where a request's checks are read from: the base, plus a fork head the requester can read. */
  private async statusRepositoryIds(
    pullRequest: PullRequest,
    base: AuthorizedRepository,
    requesterId?: string,
  ) {
    if (
      !pullRequest.headRepositoryId ||
      pullRequest.headRepositoryId === base.id
    )
      return [base.id];
    const head = await this.readableHead(
      pullRequest.headRepositoryId,
      requesterId,
    );
    return head ? [base.id, head.id] : [base.id];
  }

  /** A side's branch tip as it stands now, without the merge base and test merge `open` works out; null once its repository or branch is gone. */
  branchTip(repositoryId: string | null, branch: string, executor?: Executor) {
    return this.ranges.branchTip(repositoryId, branch, executor);
  }

  /** The test merge `refs/pull/<n>/merge` holds in the base, or null when there is none, as while the request conflicts. */
  async testMergeSha(params: PullRequestRef) {
    const { pullRequest, base } = await this.load(params);
    return resolveCommit(
      await this.materializer.open(base),
      pullMergeRef(pullRequest.number),
    );
  }

  /** The base as the request last saw it, without reading the head: the base it closed on or was merged over when kept, else the merge commit's first parent once merged, else the branch, else the base its last test merge was made on, as a closed request keeps its pull refs. */
  async baseSha(params: PullRequestRef) {
    const { pullRequest, base } = await this.load(params);
    const gitDir = await this.materializer.open(base);
    // ponytail: a request closed after its base branch was already gone kept no range, and without a test merge it has no base left to name.
    const sha =
      pullRequest.closedBaseSha ??
      (pullRequest.mergeCommitSha
        ? await resolveCommit(gitDir, `${pullRequest.mergeCommitSha}^1`)
        : ((await resolveCommit(gitDir, toBranchRef(pullRequest.baseRef))) ??
          (await resolveCommit(
            gitDir,
            `${pullMergeRef(pullRequest.number)}^1`,
          ))));
    if (!sha) throw new BranchNotFoundError(pullRequest.baseRef);
    return sha;
  }

  /** Marks a request ready for review, or turns it back into a draft. Asking for the state it is already in records nothing. */
  async setDraft(
    params: PullRequestRef & { requesterId: string; draft: boolean },
  ) {
    const { pullRequest, base } = await this.load(params);
    if (pullRequest.authorId !== params.requesterId) {
      await this.access.authorize({ ...params, operation: 'write' });
    }
    if (pullRequest.state !== 'open') {
      throw new PullRequestNotOpenError(pullRequest.state);
    }

    // Conditional, so two identical requests record one event and a request merged in the meantime is left alone.
    await this.db.transaction(async (tx) => {
      const changed = await tx
        .update(schema.pullRequest)
        .set({ draft: params.draft })
        .where(
          and(
            eq(schema.pullRequest.id, pullRequest.id),
            eq(schema.pullRequest.state, 'open'),
            ne(schema.pullRequest.draft, params.draft),
          ),
        )
        .returning({ id: schema.pullRequest.id });
      if (changed.length === 0) return;
      await tx.insert(schema.issueEvent).values({
        issueId: pullRequest.issueId,
        actorId: params.requesterId,
        type: params.draft ? 'converted_to_draft' : 'ready_for_review',
      });
      await publishEvent(tx, {
        type: params.draft
          ? 'pull_request.converted_to_draft'
          : 'pull_request.ready_for_review',
        repositoryId: base.id,
        actorId: params.requesterId,
        payload: { issueId: pullRequest.issueId },
      });
    });
    return this.expandPullRequest((await this.load(params)).pullRequest);
  }

  /** Resolves the range the request covers. A merged request reads only the base, which has held its commits since the merge, so it outlives its head branch and repository. */
  async open(params: PullRequestRef) {
    const { pullRequest, base } = await this.load(params);
    if (pullRequest.state !== 'open' && pullRequest.closedBaseSha) {
      return this.openClosed(pullRequest, base, pullRequest.closedBaseSha);
    }
    if (pullRequest.mergeCommitSha) {
      return this.openMerged(pullRequest, base, pullRequest.mergeCommitSha);
    }
    if (!pullRequest.headRepositoryId)
      return this.openDeleted(pullRequest, base);
    try {
      return await this.openLive(
        pullRequest,
        base,
        pullRequest.headRepositoryId,
      );
    } catch (error) {
      // A head or base branch deleted under an open request reads as a deleted head repository does, rather than hiding the request behind a 404; the push that deleted it closes the request.
      if (
        error instanceof BranchNotFoundError &&
        (error.branch === pullRequest.headRef ||
          error.branch === pullRequest.baseRef)
      )
        return this.openDeleted(
          pullRequest,
          base,
          await this.branchTip(
            pullRequest.headRepositoryId,
            pullRequest.headRef,
          ),
        );
      throw error;
    }
  }

  /** A request whose head or base is gone: the head where it stands, or its last known tip once it is gone too, with nothing left to diff or merge. */
  private async openDeleted(
    pullRequest: PullRequest,
    base: AuthorizedRepository,
    liveHead: string | null = null,
  ) {
    const headSha = liveHead ?? pullRequest.headSha;
    return {
      pullRequest,
      base,
      baseDirectory: await this.materializer.open(base),
      alternates: [],
      env: undefined,
      baseSha: headSha,
      headSha,
      mergeBase: null,
      headDeleted: !liveHead,
    };
  }

  /** A request read as it stood when it closed, or just before the push that merged it: the base kept then against its head, both held in the base's log by its pull refs. */
  private async openClosed(
    pullRequest: PullRequest,
    base: AuthorizedRepository,
    closedBaseSha: string,
  ) {
    const baseDirectory = await this.materializer.open(base);
    return {
      pullRequest,
      base,
      baseDirectory,
      alternates: [],
      env: undefined,
      baseSha: closedBaseSha,
      headSha: pullRequest.headSha,
      mergeBase: await mergeBase({
        gitDir: baseDirectory,
        alternates: [],
        a: closedBaseSha,
        b: pullRequest.headSha,
      }),
      headDeleted: false,
    };
  }

  private async openMerged(
    pullRequest: PullRequest,
    base: AuthorizedRepository,
    mergeCommitSha: string,
  ) {
    const baseDirectory = await this.materializer.open(base);
    const baseSha = await resolveCommit(baseDirectory, `${mergeCommitSha}^1`);
    if (!baseSha) throw new CommitNotFoundError(mergeCommitSha);

    return {
      pullRequest,
      base,
      baseDirectory,
      alternates: [],
      env: undefined,
      baseSha,
      headSha: pullRequest.headSha,
      mergeBase: await mergeBase({
        gitDir: baseDirectory,
        alternates: [],
        a: baseSha,
        b: pullRequest.headSha,
      }),
      headDeleted: false,
    };
  }

  /** The open, ready request on issue `issueId` (a draft too with `drafts`), resolved as `open` does but without an actor to authorize, for work done on nobody's behalf. Null when there is none. */
  async openReady(issueId: string, { drafts = false } = {}) {
    const [row] = await this.db
      .select({
        pullRequest: pullRequestColumns,
        base: getTableColumns(schema.repository),
      })
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .innerJoin(
        schema.repository,
        eq(schema.repository.id, schema.pullRequest.baseRepositoryId),
      )
      .where(
        and(
          eq(schema.pullRequest.issueId, issueId),
          eq(schema.pullRequest.state, 'open'),
          drafts ? undefined : eq(schema.pullRequest.draft, false),
        ),
      );
    if (!row) return null;
    // An open request always has its head: a repository heading one cannot be deleted.
    return this.openLive(
      row.pullRequest,
      row.base,
      row.pullRequest.headRepositoryId!,
    );
  }

  /** Materializes both sides and resolves the branches as they stand now. `baseSha` stands in for the base tip, such as the merge commit of the stack entry below, which is not on the branch yet. */
  async openLive<Base extends Repository>(
    pullRequest: PullRequest,
    base: Base,
    headRepositoryId: string,
    { baseSha: baseOverride }: { baseSha?: string } = {},
  ) {
    const [head] = await this.db
      .select()
      .from(schema.repository)
      .where(eq(schema.repository.id, headRepositoryId));

    const [baseDirectory, headDirectory] = await Promise.all([
      this.materializer.open(base),
      this.materializer.open(head),
    ]);
    const alternates = head.id === base.id ? [] : [headDirectory];

    const baseSha =
      baseOverride ??
      (await this.resolveBranch(baseDirectory, pullRequest.baseRef));
    const headSha = await this.resolveBranch(
      headDirectory,
      pullRequest.headRef,
    );
    // The pull refs follow the branch, never a base that has not landed.
    if (!baseOverride)
      this.pullRefs.reconcileInBackground({
        pullRequestId: pullRequest.id,
        number: pullRequest.number,
        gitDir: baseDirectory,
        baseSha,
        headSha,
      });

    return {
      pullRequest,
      base,
      head,
      baseDirectory,
      headDirectory,
      alternates,
      env: alternates.length
        ? {
            GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(
              headDirectory,
              'objects',
            ),
          }
        : undefined,
      baseSha,
      headSha,
      mergeBase: await mergeBase({
        gitDir: baseDirectory,
        alternates,
        a: baseSha,
        b: headSha,
      }),
      headDeleted: false,
    };
  }

  async load({
    username,
    repo,
    number,
    requesterId,
    operation,
  }: PullRequestRef) {
    const base = await this.access.authorize({
      username,
      repo,
      requesterId,
      operation,
    });
    const [pullRequest] = await this.db
      .select(pullRequestColumns)
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .where(
        and(
          eq(schema.issue.repositoryId, base.id),
          eq(schema.issue.number, number),
        ),
      );
    if (!pullRequest) throw new PullRequestNotFoundError();

    return { pullRequest, base };
  }

  private async resolveBranch(gitDir: string, branch: string) {
    const sha = await resolveCommit(gitDir, toBranchRef(branch));
    if (!sha) throw new BranchNotFoundError(branch);
    return sha;
  }

  /** `owner:branch` names a branch on another repository in the same fork network - the base itself, a fork of it, or the repository the base was forked from. Anything else is not a pull request, it is two unrelated repos. */
  private async resolveHead(
    base: Repository,
    head: string,
    requesterId: string,
  ) {
    if (!head.includes(':')) return base;

    const owner = head.slice(0, head.indexOf(':'));
    const candidates = await this.db
      .select(getTableColumns(schema.repository))
      .from(schema.repository)
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .leftJoin(
        schema.organization,
        eq(schema.organization.id, schema.repository.organizationId),
      )
      .where(sameName(ownerNameOf(schema.user, schema.organization), owner));

    const related = candidates.find(
      (candidate) =>
        candidate.id === base.id ||
        candidate.parentRepositoryId === base.id ||
        candidate.id === base.parentRepositoryId,
    );
    if (!related) throw new UnrelatedRepositoriesError();

    return this.access.authorize({
      username: owner,
      repo: related.slug,
      requesterId,
      operation: 'read',
    });
  }

  private async expandPullRequest(pullRequest: PullRequest) {
    const [expanded] = await this.expandPullRequests([pullRequest]);
    return expanded;
  }

  private async expandPullRequests(pullRequests: PullRequest[]) {
    if (pullRequests.length === 0) return [];
    const repositoryIds = pullRequests.flatMap((pullRequest) =>
      pullRequest.headRepositoryId
        ? [pullRequest.baseRepositoryId, pullRequest.headRepositoryId]
        : [pullRequest.baseRepositoryId],
    );
    const [sides, authors, labels] = await Promise.all([
      this.db
        .select({
          repositoryId: schema.repository.id,
          slug: schema.repository.slug,
          username: ownerNameOf(schema.user, schema.organization),
        })
        .from(schema.repository)
        .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
        .leftJoin(
          schema.organization,
          eq(schema.organization.id, schema.repository.organizationId),
        )
        .where(inArray(schema.repository.id, [...new Set(repositoryIds)])),
      this.db
        .select({
          id: schema.user.id,
          username: schema.user.username,
          name: schema.user.name,
          image: schema.user.image,
        })
        .from(schema.user)
        .where(
          inArray(schema.user.id, [
            ...new Set(pullRequests.map((pullRequest) => pullRequest.authorId)),
          ]),
        ),
      this.issues.labelsOf(pullRequests.map(({ issueId }) => issueId)),
    ]);

    // One query for the page, not one per request.
    const stackById = await this.stacks.stackOf(
      pullRequests.map((pullRequest) => pullRequest.id),
    );
    const sideById = new Map(sides.map((side) => [side.repositoryId, side]));
    const authorById = new Map(authors.map((author) => [author.id, author]));
    // A deleted head repository has no row, and reads as null rather than as some other repository.
    const sideOf = (repositoryId: string | null, ref: string) => {
      const row = repositoryId ? sideById.get(repositoryId) : undefined;
      return { username: row?.username ?? null, slug: row?.slug ?? null, ref };
    };

    return pullRequests.map((pullRequest) => {
      const author = authorById.get(pullRequest.authorId);
      return {
        id: pullRequest.id,
        number: pullRequest.number,
        title: pullRequest.title,
        body: pullRequest.body,
        state: pullRequest.state,
        draft: pullRequest.draft,
        base: sideOf(pullRequest.baseRepositoryId, pullRequest.baseRef),
        head: sideOf(pullRequest.headRepositoryId, pullRequest.headRef),
        headSha: pullRequest.headSha,
        mergeCommitSha: pullRequest.mergeCommitSha,
        authorUsername: author?.username ?? '',
        authorName: author?.name ?? null,
        authorImage: author?.image ?? null,
        createdAt: pullRequest.createdAt.toISOString(),
        updatedAt: pullRequest.updatedAt.toISOString(),
        labels: labels.get(pullRequest.issueId) ?? [],
        commentCount: pullRequest.commentCount,
        stack: stackById.has(pullRequest.id)
          ? {
              number: stackById.get(pullRequest.id)!.number,
              size: stackById.get(pullRequest.id)!.size,
              position: stackById.get(pullRequest.id)!.position,
            }
          : null,
      };
    });
  }
}

export type LiveComparison = Awaited<
  ReturnType<PullRequestsService['openLive']>
>;

interface CompareParams {
  username: string;
  repo: string;
  requesterId: string;
  base: string;
  head: string;
}

export interface PullRequestRef {
  username: string;
  repo: string;
  number: number;
  requesterId?: string;
  operation?: RepositoryOperation;
}
