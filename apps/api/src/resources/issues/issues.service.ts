import { type Database, schema } from '@ghost/db';
import { atLeast, type Role } from '@ghost/permissions';
import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  isNotNull,
  ne,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias, type PgColumn } from 'drizzle-orm/pg-core';

import { DATABASE } from '../../database/database.module.js';
import { currentViaAppId, viaAppOf } from '../../lib/apps/via-app.js';
import type { Executor } from '../../lib/db/executor.js';
import { keyset } from '../../lib/db/keyset.js';
import { escapeLike, isoTimestamp, sameName } from '../../lib/db/sql.js';
import { forgetEdits, lastBodyEditOf } from '../../lib/edits/body-edits.js';
import { recordEdit } from '../../lib/edits/record-edit.js';
import { publishEvent } from '../../lib/events/events.js';
import { assertNotImporting } from '../../lib/imports/importing.js';
import { canEditThread } from '../../lib/issues/can-edit-thread.js';
import { assertMayEdit } from '../../lib/issues/assert-may-edit.js';
import { closeIssue } from '../../lib/issues/close-issue.js';
import {
  closePullRequest,
  RETARGETED,
} from '../../lib/pull-requests/close-pull-request.js';
import {
  CannotDeletePullRequestError,
  InvalidLabelNameError,
  IssueCommentNotFoundError,
  IssueEventNotFoundError,
  AssigneeNotEligibleError,
  IssueNotFoundError,
  IssueNotOpenError,
  LabelAlreadyExistsError,
  LabelNotFoundError,
  PullRequestReopenError,
} from '../../lib/issues/issues.errors.js';
import { touchIssue } from '../../lib/issues/touch-issue.js';
import {
  pendingReviewRequestFor,
  type ReviewRequested,
} from '../../lib/pull-requests/review-requested.js';
import {
  notReplyOnly,
  selectReviews,
} from '../../lib/pull-requests/reviews.js';
import {
  ownerNameOf,
  readableRepositoryIds,
  type Repository,
  type RepositoryOperation,
  repositoryFullNameOf,
} from '../../lib/repositories/access/repository-access.js';
import type { Violation } from '../../lib/rulesets/rulesets.types.js';
import {
  reviewStandsAt,
  type ReviewFilter,
} from '../../lib/pull-requests/review-verdicts.js';
import { threadSortKeys } from '../../lib/issues/thread-sort.js';
import { PullRefsService } from '../../services/git/pull-refs/pull-refs.service.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import { MergedPullReferencesService } from '../../services/issues/merged-pull-references.service.js';
import { IssueReferencesService } from '../../services/issues/issue-references.service.js';
import { PullRequestRangesService } from '../../services/pull-requests/pull-request-ranges.service.js';
import { ThreadTemplatesService } from '../../services/thread-templates/thread-templates.service.js';
import { UsersService } from '../../services/users/users.service.js';
import type { CreateIssueRequestDTO } from './dto/create-issue.dto.js';
import type { AssigneeDTO, GetIssuesQueryDTO } from './dto/issue.dto.js';
import type { LabelDTO } from './dto/label.dto.js';

// A name with surrounding whitespace would come back different from what was sent, and `.` or `..` in a label's URL is a dot segment clients collapse.
const LABEL_NAME = /^(?!\.\.?$)\S(?:[\s\S]*\S)?$/;

/** Filters and paging the GitHub REST layer needs beyond Ghost's own list: offset pages, pull requests alongside issues, `since`, and any or no assignee. */
export type IssueListOptions = {
  offset?: number;
  /** The order the query's cursor was handed out in, when the page is read from the other end; defaults to the query's direction. */
  cursorDirection?: 'asc' | 'desc';
  includePullRequests?: boolean;
  /** Lists only pull requests, narrowed by their own state and branches; overrides `includePullRequests`. */
  pullRequests?: {
    states?: (typeof schema.pullRequestState.enumValues)[number][];
    baseRef?: string;
    headRef?: string;
    /** The login or organization owning the head repository, as in GitHub's `head=owner:branch`. */
    headOwner?: string;
    review?: ReviewFilter;
  };
  since?: Date;
  assigned?: boolean;
  /** Pull requests with a pending review request. */
  reviewRequested?: ReviewRequested;
};

const NO_ROWS = {
  rows: [] as Issue[],
  total: 0,
  openCount: 0,
  closedCount: 0,
  nextCursor: null,
  hasMore: false,
};

const labelColumns = {
  id: schema.label.id,
  name: schema.label.name,
  description: schema.label.description,
  color: schema.label.color,
  createdAt: isoTimestamp(schema.label.createdAt),
  updatedAt: isoTimestamp(schema.label.updatedAt),
};

const commentColumns = {
  id: schema.issueComment.id,
  viaApp: viaAppOf(schema.issueComment.viaAppId),
  lastEdit: lastBodyEditOf('issue_comment', schema.issueComment.id),
  body: schema.issueComment.body,
  createdAt: isoTimestamp(schema.issueComment.createdAt),
  updatedAt: isoTimestamp(schema.issueComment.updatedAt),
};

// The author is joined when comments are listed; a write already knows who made it.
const commentColumnsWithAuthor = {
  ...commentColumns,
  authorUsername: sql<string>`coalesce(${schema.user.username}, '')`,
  authorName: schema.user.name,
};

const eventSource = alias(schema.issue, 'event_source');
const eventSourceRepository = alias(
  schema.repository,
  'event_source_repository',
);
const eventSourceOwner = alias(schema.user, 'event_source_owner');
const eventSourceOrganization = alias(
  schema.organization,
  'event_source_organization',
);

/** Events keep the username they named; its account's display name is read as it is now, null once nobody holds that username. */
const namedUser = alias(schema.user, 'named_user');
const nameOfUsername = (username: PgColumn) =>
  sql<
    string | null
  >`(select ${namedUser.name} from ${schema.user} ${namedUser} where ${namedUser.username} = ${username})`;

const DEFAULT_PAGE_SIZE = 20;

type Issue = typeof schema.issue.$inferSelect;
type IssueEventType = (typeof schema.issueEventType.enumValues)[number];

@Injectable()
export class IssuesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly users: UsersService,
    private readonly access: RepositoryAccessService,
    private readonly references: IssueReferencesService,
    private readonly ranges: PullRequestRangesService,
    private readonly pullRefs: PullRefsService,
    private readonly mergedReferences: MergedPullReferencesService,
    private readonly templates: ThreadTemplatesService,
  ) {}

  async createIssue({
    username,
    repo,
    requesterId,
    body,
  }: {
    username: string;
    repo: string;
    requesterId: string;
    body: CreateIssueRequestDTO;
  }) {
    const repository = await this.access.authorize({
      username,
      repo,
      requesterId,
    });

    const triage = atLeast(repository.viewerRole, 'triage');
    const wanted = {
      labels: dedupe(body.labels ?? []),
      assignees: dedupe(body.assignees ?? []),
    };
    // From someone who cannot triage, only what one of the repository's templates puts on an issue stays; the rest is dropped rather than refused, as on GitHub.
    const templates =
      triage || wanted.labels.length + wanted.assignees.length === 0
        ? []
        : (await this.templates.issueTemplatesOf(repository)).templates;
    const allowed = (key: keyof typeof wanted) => {
      if (triage) return wanted[key];
      const offered = new Set(
        templates.flatMap((template) =>
          template[key].map((name) => name.toLowerCase()),
        ),
      );
      return wanted[key].filter((name) => offered.has(name.toLowerCase()));
    };
    const labels = await this.resolveLabels(repository.id, allowed('labels'));
    const assignees = await this.resolveAssignees(
      repository.id,
      allowed('assignees'),
    );

    const created = await this.open(
      {
        repository,
        title: body.title,
        body: body.body ?? null,
        authorId: requesterId,
        isPullRequest: false,
      },
      async (tx, row) => {
        if (labels.length > 0) {
          await tx.insert(schema.issueLabel).values(
            labels.map((label) => ({
              issueId: row.id,
              labelId: label.id,
            })),
          );
          for (const label of labels) {
            await this.recordEvent(tx, row.id, requesterId, 'labeled', {
              labelName: label.name,
            });
          }
        }

        if (assignees.length > 0) {
          await tx.insert(schema.issueAssignee).values(
            assignees.map((user) => ({
              issueId: row.id,
              userId: user.id,
            })),
          );
          for (const user of assignees) {
            await this.recordEvent(tx, row.id, requesterId, 'assigned', {
              assigneeUsername: user.username ?? '',
            });
          }
        }
      },
    );

    return this.expandIssue(created, requesterId, repository.viewerRole);
  }

  /** Inserts an issue or pull request with the repository's next number, records its opening and references, then runs `extend` in the same transaction. */
  async open(
    {
      repository,
      title,
      body,
      authorId,
      isPullRequest,
    }: {
      repository: Repository;
      title: string;
      body: string | null;
      authorId: string;
      isPullRequest: boolean;
    },
    extend: (tx: Executor, row: Issue) => Promise<void>,
  ) {
    const values = {
      repositoryId: repository.id,
      title,
      body,
      authorId,
      viaAppId: currentViaAppId(),
      isPullRequest,
    };

    return this.db.transaction(async (tx) => {
      await assertNotImporting(tx, repository.id);
      // Bumping the counter row-locks the repository, so concurrent opens take turns; a deleted number is never taken again.
      const [{ number }] = await tx
        .update(schema.repository)
        .set({
          lastIssueNumber: sql`${schema.repository.lastIssueNumber} + 1`,
        })
        .where(eq(schema.repository.id, repository.id))
        .returning({ number: schema.repository.lastIssueNumber });
      const [row] = await tx
        .insert(schema.issue)
        .values({ ...values, number })
        .returning();
      if (!row) throw new Error('Issue insert returned no rows');

      await this.recordEvent(tx, row.id, authorId, 'opened', {});
      await publishEvent(tx, {
        type: 'issue.opened',
        repositoryId: repository.id,
        actorId: authorId,
        payload: { issueId: row.id },
      });
      await this.references.record(
        tx,
        {
          type: 'issue',
          id: row.id,
          repository,
          issueId: row.id,
          actorId: authorId,
        },
        body,
      );
      await extend(tx, row);
      return row;
    });
  }

  async getIssues(
    {
      username,
      repo,
      requesterId,
      query,
    }: {
      username: string;
      repo: string;
      requesterId?: string;
      query: GetIssuesQueryDTO;
    },
    options: IssueListOptions = {},
  ) {
    const repository = await this.access.authorize({
      username,
      repo,
      requesterId,
    });
    const { rows, ...counts } = await this.listIssues(
      (column) => eq(column, repository.id),
      query,
      options,
      requesterId,
    );
    return {
      ...counts,
      issues: await this.expandIssues(
        rows,
        requesterId,
        () => repository.viewerRole,
      ),
    };
  }

  async searchIssues(
    {
      requesterId,
      repositories,
      query,
    }: {
      requesterId?: string;
      /** A condition over `repository` joined with its owning `user` and `organization`. */
      repositories: SQL | undefined;
      query: GetIssuesQueryDTO;
    },
    options: IssueListOptions = {},
  ) {
    const readable = readableRepositoryIds(
      this.db,
      requesterId ? { userId: requesterId } : null,
      repositories,
    );
    const { rows, ...counts } = await this.listIssues(
      (column) => inArray(column, readable),
      query,
      options,
      requesterId,
    );
    const roles = new Map(
      await Promise.all(
        [...new Set(rows.map((row) => row.repositoryId))].map(
          async (repositoryId) =>
            [
              repositoryId,
              (await this.access.authorizeById({ repositoryId, requesterId }))
                .viewerRole,
            ] as const,
        ),
      ),
    );
    return {
      ...counts,
      issues: await this.expandIssues(
        rows,
        requesterId,
        (repositoryId) => roles.get(repositoryId) ?? null,
      ),
    };
  }

  /** `inRepositories` takes the column holding a repository id, so one scope narrows both the issues and the labels they are filtered by. */
  private async listIssues(
    inRepositories: (repositoryId: PgColumn) => SQL | undefined,
    query: GetIssuesQueryDTO,
    options: IssueListOptions,
    requesterId: string | undefined,
  ) {
    const state = query.state ?? 'open';
    const list = keyset({
      cursor: query.cursor,
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      direction: query.direction,
      cursorDirection: options.cursorDirection,
      keys: threadSortKeys(query.sort ?? 'created', schema.issue.id),
    });

    const filter = await this.threadFilter(inRepositories, query, requesterId);
    if (!filter) return NO_ROWS;

    const assignment = this.db
      .select({ issueId: schema.issueAssignee.issueId })
      .from(schema.issueAssignee)
      .where(eq(schema.issueAssignee.issueId, schema.issue.id));
    const pulls = options.pullRequests;
    const pullRequest = pulls
      ? this.db
          .select({ issueId: schema.pullRequest.issueId })
          .from(schema.pullRequest)
          .where(
            and(
              eq(schema.pullRequest.issueId, schema.issue.id),
              pulls.states?.length
                ? inArray(schema.pullRequest.state, pulls.states)
                : undefined,
              pulls.baseRef
                ? eq(schema.pullRequest.baseRef, pulls.baseRef)
                : undefined,
              pulls.headRef
                ? eq(schema.pullRequest.headRef, pulls.headRef)
                : undefined,
              pulls.review ? reviewStandsAt(this.db, pulls.review) : undefined,
              pulls.headOwner
                ? inArray(
                    schema.pullRequest.headRepositoryId,
                    this.db
                      .select({ id: schema.repository.id })
                      .from(schema.repository)
                      .innerJoin(
                        schema.user,
                        eq(schema.user.id, schema.repository.ownerId),
                      )
                      .leftJoin(
                        schema.organization,
                        eq(
                          schema.organization.id,
                          schema.repository.organizationId,
                        ),
                      )
                      .where(
                        sameName(
                          ownerNameOf(schema.user, schema.organization),
                          pulls.headOwner,
                        ),
                      ),
                  )
                : undefined,
            ),
          )
      : undefined;
    const wanted = options.reviewRequested;
    const reviewRequest = wanted
      ? this.db
          .select({ id: schema.pullRequestReviewRequest.id })
          .from(schema.pullRequestReviewRequest)
          .innerJoin(
            schema.pullRequest,
            eq(
              schema.pullRequest.id,
              schema.pullRequestReviewRequest.pullRequestId,
            ),
          )
          .where(
            and(
              eq(schema.pullRequest.issueId, schema.issue.id),
              pendingReviewRequestFor(this.db, wanted),
            ),
          )
      : undefined;
    const baseClause = (forState: 'open' | 'closed' | 'all') =>
      and(
        inRepositories(schema.issue.repositoryId),
        pullRequest
          ? exists(pullRequest)
          : options.includePullRequests
            ? undefined
            : eq(schema.issue.isPullRequest, false),
        forState === 'all' ? undefined : eq(schema.issue.state, forState),
        options.since ? gte(schema.issue.updatedAt, options.since) : undefined,
        options.assigned === undefined
          ? undefined
          : options.assigned
            ? exists(assignment)
            : not(exists(assignment)),
        reviewRequest ? exists(reviewRequest) : undefined,
        filter.where,
      );

    const rows = await this.db
      .select()
      .from(schema.issue)
      .where(and(baseClause(state === 'all' ? 'all' : state), list.where))
      .orderBy(...list.orderBy)
      .limit(list.limit)
      // ponytail: OFFSET scans the rows it skips; REST pages deep into a huge repository get slower, keyset via a cursor in Link if that matters.
      .offset(options.offset ?? 0);

    const { page, hasMore, nextCursor } = list.page(rows);

    const [[totalRow], [openRow], [closedRow]] = await Promise.all([
      this.db
        .select({ total: count() })
        .from(schema.issue)
        .where(baseClause('all')),
      this.db
        .select({ total: count() })
        .from(schema.issue)
        .where(baseClause('open')),
      this.db
        .select({ total: count() })
        .from(schema.issue)
        .where(baseClause('closed')),
    ]);

    return {
      rows: page,
      total: totalRow?.total ?? 0,
      openCount: openRow?.total ?? 0,
      closedCount: closedRow?.total ?? 0,
      nextCursor,
      hasMore,
    };
  }

  /** The filters read off the issue row, which issues and pull requests share. Null when one names a person or label that does not exist, or `@me` signed out, so nothing can match. */
  async threadFilter(
    inRepositories: (repositoryId: PgColumn) => SQL | undefined,
    query: Pick<
      GetIssuesQueryDTO,
      'q' | 'author' | 'assignee' | 'labels' | 'label'
    >,
    requesterId: string | undefined,
  ) {
    const labelNames = dedupe(
      [...(query.labels ?? '').split(','), ...(query.label ?? [])]
        // In any case, as labels are looked up: two spellings of one are not two labels to carry.
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean),
    );
    const labelFilterIds = await this.labelIdsForFilter(
      inRepositories,
      labelNames,
    );
    if (labelNames.length > 0 && labelFilterIds === null) {
      return null;
    }

    const userIdOf = (login: string) =>
      login === '@me' ? requesterId : this.users.findUserId(login);
    const authorId = query.author ? await userIdOf(query.author) : undefined;
    if (query.author && !authorId) {
      return null;
    }
    const unassigned = query.assignee === 'none';
    const assigneeId =
      query.assignee && !unassigned
        ? await userIdOf(query.assignee)
        : undefined;
    if (query.assignee && !unassigned && !assigneeId) {
      return null;
    }

    const assignment = (userId?: string) =>
      this.db
        .select({ issueId: schema.issueAssignee.issueId })
        .from(schema.issueAssignee)
        .where(
          and(
            eq(schema.issueAssignee.issueId, schema.issue.id),
            userId ? eq(schema.issueAssignee.userId, userId) : undefined,
          ),
        );

    const search = query.q?.trim();
    const searchClause = search
      ? or(
          ilike(schema.issue.title, `%${escapeLike(search)}%`),
          ilike(schema.issue.body, `%${escapeLike(search)}%`),
        )
      : undefined;

    return {
      where: and(
        authorId ? eq(schema.issue.authorId, authorId) : undefined,
        labelFilterIds?.length
          ? inArray(
              schema.issue.id,
              this.issuesWithAllLabels(labelFilterIds, labelNames.length),
            )
          : undefined,
        assigneeId ? exists(assignment(assigneeId)) : undefined,
        unassigned ? not(exists(assignment())) : undefined,
        searchClause,
      ),
    };
  }

  async getIssue(params: IssueRef) {
    const { issue, base } = await this.load(params);
    return this.expandIssue(issue, params.requesterId, base.viewerRole);
  }

  /** Title and body only — state moves through close/reopen. */
  async updateIssue(
    params: IssueRef & {
      requesterId: string;
      body: { title?: string; body?: string | null };
    },
  ) {
    const { issue, base, write } = await this.editIssue(params);
    const updated = write ? await this.db.transaction(write) : issue;
    return this.expandIssue(updated, params.requesterId, base.viewerRole);
  }

  /** Loads and authorizes an edit, and hands back its writes, null when it changes nothing, for the caller to run in a transaction: its own, or one an edit must commit together with, as a pull request's retarget does. */
  async editIssue(
    params: IssueRef & {
      requesterId: string;
      body: { title?: string; body?: string | null };
    },
  ) {
    const { issue, base } = await this.load(params);
    if (issue.authorId !== params.requesterId) {
      await this.access.authorize({ ...params, operation: 'write' });
    }

    const { title, body } = params.body;
    if (title === undefined && body === undefined)
      return { issue, base, write: null };
    return {
      issue,
      base,
      // `baseRef`: the caller retargeted the request in the same transaction, so its edit and this one are one issue.edited.
      write: (tx: Executor, baseRef?: { from: string; to: string }) =>
        this.writeEdit(tx, {
          issue,
          base,
          requesterId: params.requesterId,
          title,
          body,
          baseRef,
        }),
    };
  }

  private async writeEdit(
    tx: Executor,
    {
      issue,
      base,
      requesterId,
      title,
      body,
      baseRef,
    }: Awaited<ReturnType<IssuesService['load']>> & {
      requesterId: string;
      title?: string;
      body?: string | null;
      baseRef?: { from: string; to: string };
    },
  ) {
    const [before] = await tx
      .select({ title: schema.issue.title, body: schema.issue.body })
      .from(schema.issue)
      .where(eq(schema.issue.id, issue.id))
      .for('no key update');
    if (!before) throw new IssueNotFoundError();
    const oldTitle = before.title;
    const [row] = await tx
      .update(schema.issue)
      .set({
        ...(title === undefined ? {} : { title }),
        ...(body === undefined ? {} : { body }),
      })
      .where(eq(schema.issue.id, issue.id))
      .returning();
    if (!row) throw new IssueNotFoundError();

    if (title !== undefined && title !== oldTitle) {
      await this.recordEvent(tx, issue.id, requesterId, 'renamed', {
        oldTitle,
        newTitle: title,
      });
    }
    if (body !== undefined) {
      await this.recordEvent(tx, issue.id, requesterId, 'edited', {});
      await this.references.record(
        tx,
        {
          type: 'issue',
          id: issue.id,
          repository: base,
          issueId: issue.id,
          actorId: requesterId,
        },
        body,
      );
    }
    const changes = await recordEdit(tx, {
      repositoryId: base.id,
      targetType: 'issue',
      targetId: issue.id,
      editorId: requesterId,
      before: { ...before, base: baseRef?.from },
      after: { title, body, base: baseRef?.to },
    });
    if (changes) {
      await publishEvent(tx, {
        type: 'issue.edited',
        repositoryId: base.id,
        actorId: requesterId,
        payload: { issueId: issue.id, changes },
      });
    }
    return row;
  }

  /** Deletes an issue and everything hanging off it, for good; its number is never given out again. Admins only, except an app's bot acting through an installation, whose `issues: write` AppPermissionGuard has already checked. Pull requests cannot be deleted. */
  async deleteIssue(
    params: IssueRef & { requesterId: string; asInstallation?: boolean },
  ) {
    const base = await this.access.authorize({
      ...params,
      operation: params.asInstallation ? 'write' : 'admin',
    });

    await this.db.transaction(async (tx) => {
      await assertNotImporting(tx, base.id);
      const [issue] = await tx
        .select()
        .from(schema.issue)
        .where(
          and(
            eq(schema.issue.repositoryId, base.id),
            eq(schema.issue.number, params.number),
          ),
        )
        .for('update');
      if (!issue) throw new IssueNotFoundError();
      if (issue.isPullRequest) throw new CannotDeletePullRequestError();

      await forgetEdits(
        tx,
        'issue_comment',
        sql`(select ${schema.issueComment.id} from ${schema.issueComment} where ${schema.issueComment.issueId} = ${issue.id})`,
      );
      await forgetEdits(tx, 'issue', [issue.id]);
      await tx.delete(schema.issue).where(eq(schema.issue.id, issue.id));
      await publishEvent(tx, {
        type: 'issue.deleted',
        repositoryId: base.id,
        actorId: params.requesterId,
        payload: {
          issue: {
            id: issue.id,
            number: issue.number,
            title: issue.title,
            body: issue.body,
            state: issue.state,
            authorId: issue.authorId,
          },
        },
      });
    });
    return { deleted: true };
  }

  async closeIssue(params: IssueRef & { requesterId: string }) {
    const { issue, base } = await this.load(params);
    if (issue.authorId !== params.requesterId) {
      await this.access.authorize({ ...params, operation: 'triage' });
    }
    if (issue.state !== 'open') throw new IssueNotOpenError(issue.state);

    // Read before the transaction: git has no part in it, and the branches may move on once the request is closed. A request retargeted meanwhile is read again, so its close is worked out on the base it targets.
    for (;;) {
      const [request] = issue.isPullRequest
        ? await this.db
            .select()
            .from(schema.pullRequest)
            .where(eq(schema.pullRequest.issueId, issue.id))
        : [];
      // a request whose base already holds its head is merged, though the push that did it may still be being recorded
      const closing = request ? await this.ranges.atClose(request) : null;

      const outcome = await this.db.transaction(async (tx) => {
        const target = { issueId: issue.id, actorId: params.requesterId };
        const row = request
          ? await closePullRequest(tx, {
              ...target,
              closing,
              baseRef: request.baseRef,
              branchTip: this.ranges.branchTip,
            })
          : await closeIssue(tx, target);
        if (!row) throw new IssueNotOpenError('closed');
        return row === RETARGETED ? row : { retargeted: null, ...row };
      });
      if (outcome === RETARGETED) continue;
      const { retargeted, ...closed } = outcome;
      if (retargeted) this.pullRefs.syncInBackground(retargeted);
      if (request && closing?.state === 'merged')
        await this.mergedReferences.close({
          issueId: issue.id,
          baseRepositoryId: base.id,
          baseRef: request.baseRef,
          actorId: params.requesterId,
        });
      return this.expandIssue(closed, params.requesterId, base.viewerRole);
    }
  }

  /** A pull request reopens only through PullRequestsService.reopenPullRequest, which passes `reopenPullRequest` to reopen its row in the same transaction. */
  async reopenIssue(
    params: IssueRef & { requesterId: string },
    reopenPullRequest?: (tx: Executor) => Promise<void>,
  ) {
    const { issue, base } = await this.load(params);
    if (issue.authorId !== params.requesterId) {
      await this.access.authorize({ ...params, operation: 'triage' });
    }
    if (issue.state !== 'closed') throw new IssueNotOpenError(issue.state);
    if (issue.isPullRequest && !reopenPullRequest)
      throw new PullRequestReopenError();

    const reopened = await this.db.transaction(async (tx) => {
      await reopenPullRequest?.(tx);
      const [row] = await tx
        .update(schema.issue)
        .set({ state: 'open', closedAt: null, closedById: null })
        .where(eq(schema.issue.id, issue.id))
        .returning();
      if (!row) throw new IssueNotFoundError();

      await this.recordEvent(tx, issue.id, params.requesterId, 'reopened', {});
      await publishEvent(tx, {
        type: 'issue.reopened',
        repositoryId: base.id,
        actorId: params.requesterId,
        payload: { issueId: issue.id },
      });
      return row;
    });
    return this.expandIssue(reopened, params.requesterId, base.viewerRole);
  }

  /** Anyone who can read the issue can read its comments, and anyone who can read it can add one — the same bar GitHub sets for a public repository. */
  async getComments(params: IssueRef) {
    const { issue } = await this.load(params);

    // ponytail: unpaginated, add a cursor if a thread ever outgrows one page
    const comments = await this.db
      .select(commentColumnsWithAuthor)
      .from(schema.issueComment)
      .innerJoin(schema.user, eq(schema.user.id, schema.issueComment.authorId))
      .where(eq(schema.issueComment.issueId, issue.id))
      .orderBy(asc(schema.issueComment.createdAt), asc(schema.issueComment.id));

    return { comments };
  }

  /** One page of comments in GitHub's REST order, for one issue when `number` is given or else for the whole repository; GitHub's numeric id and the issue each belongs to come with every comment. */
  async getCommentPage(params: {
    username: string;
    repo: string;
    requesterId?: string;
    number?: number;
    sort: 'created' | 'updated';
    direction: 'asc' | 'desc';
    since?: Date;
    offset: number;
    limit: number;
  }) {
    const scope =
      params.number === undefined
        ? eq(
            schema.issue.repositoryId,
            (await this.access.authorize(params)).id,
          )
        : eq(
            schema.issue.id,
            (await this.load({ ...params, number: params.number })).issue.id,
          );
    const where = and(
      scope,
      params.since
        ? gte(schema.issueComment.updatedAt, params.since)
        : undefined,
    );
    const order = params.direction === 'desc' ? desc : asc;
    const [comments, [total]] = await Promise.all([
      this.db
        .select({
          ...commentColumnsWithAuthor,
          numericId: schema.issueComment.numericId,
          issueNumber: schema.issue.number,
          isPullRequest: schema.issue.isPullRequest,
        })
        .from(schema.issueComment)
        .innerJoin(
          schema.issue,
          eq(schema.issue.id, schema.issueComment.issueId),
        )
        .innerJoin(
          schema.user,
          eq(schema.user.id, schema.issueComment.authorId),
        )
        .where(where)
        .orderBy(
          order(
            params.sort === 'updated'
              ? schema.issueComment.updatedAt
              : schema.issueComment.createdAt,
          ),
          order(schema.issueComment.id),
        )
        .limit(params.limit)
        .offset(params.offset),
      this.db
        .select({ total: count() })
        .from(schema.issueComment)
        .innerJoin(
          schema.issue,
          eq(schema.issue.id, schema.issueComment.issueId),
        )
        .where(where),
    ]);
    return { comments, total: total?.total ?? 0 };
  }

  async createComment(
    params: IssueRef & { requesterId: string; body: string },
  ) {
    const { issue, base } = await this.load(params);

    const created = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(schema.issueComment)
        .values({
          issueId: issue.id,
          authorId: params.requesterId,
          viaAppId: currentViaAppId(),
          body: params.body,
        })
        .returning(commentColumns);
      if (!row) throw new Error('Comment insert returned no rows');
      await publishEvent(tx, {
        type: 'issue.commented',
        repositoryId: base.id,
        actorId: params.requesterId,
        payload: { issueId: issue.id, commentId: row.id },
      });

      await this.references.record(
        tx,
        {
          type: 'comment',
          id: row.id,
          repository: base,
          issueId: issue.id,
          actorId: params.requesterId,
        },
        params.body,
      );

      await tx
        .update(schema.issue)
        .set({
          commentCount: sql`${schema.issue.commentCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(schema.issue.id, issue.id));

      return row;
    });

    const author = await this.users.getUserById(params.requesterId);
    return {
      ...created,
      authorUsername: author.username ?? '',
      authorName: author.name,
    };
  }

  async updateComment(
    params: IssueRef & {
      requesterId: string;
      commentId: string;
      body: string;
    },
  ) {
    const { issue, base } = await this.load(params);
    const [comment] = await this.db
      .select()
      .from(schema.issueComment)
      .where(
        and(
          eq(schema.issueComment.id, params.commentId),
          eq(schema.issueComment.issueId, issue.id),
        ),
      );
    if (!comment) throw new IssueCommentNotFoundError();

    const updated = await this.db.transaction(async (tx) => {
      const [before] = await tx
        .select({ body: schema.issueComment.body })
        .from(schema.issueComment)
        .where(eq(schema.issueComment.id, comment.id))
        .for('no key update');
      if (!before) throw new IssueCommentNotFoundError();
      assertMayEdit({
        authorId: comment.authorId,
        requesterId: params.requesterId,
        viewerRole: base.viewerRole,
        before: before.body,
        after: params.body,
      });
      const changes = await recordEdit(tx, {
        repositoryId: base.id,
        targetType: 'issue_comment',
        targetId: comment.id,
        editorId: params.requesterId,
        before,
        after: { body: params.body },
      });
      const [row] = await tx
        .update(schema.issueComment)
        .set({ body: params.body })
        .where(eq(schema.issueComment.id, comment.id))
        .returning(commentColumns);
      if (!row) throw new IssueCommentNotFoundError();
      if (changes) {
        await publishEvent(tx, {
          type: 'issue.comment_edited',
          repositoryId: base.id,
          actorId: params.requesterId,
          payload: { issueId: issue.id, commentId: comment.id, changes },
        });
      }

      await this.references.record(
        tx,
        {
          type: 'comment',
          id: comment.id,
          repository: base,
          issueId: issue.id,
          actorId: comment.authorId,
        },
        params.body,
      );
      await touchIssue(tx, issue.id);
      return row;
    });

    const author = await this.users.getUserById(comment.authorId);
    return {
      ...updated,
      authorUsername: author.username ?? '',
      authorName: author.name,
    };
  }

  async deleteComment(
    params: IssueRef & { requesterId: string; commentId: string },
  ) {
    const { issue, base } = await this.load(params);
    const [comment] = await this.db
      .select()
      .from(schema.issueComment)
      .where(
        and(
          eq(schema.issueComment.id, params.commentId),
          eq(schema.issueComment.issueId, issue.id),
        ),
      );
    if (!comment) throw new IssueCommentNotFoundError();
    if (comment.authorId !== params.requesterId) {
      await this.access.authorize({ ...params, operation: 'write' });
    }

    await this.db.transaction(async (tx) => {
      await tx
        .delete(schema.issueComment)
        .where(eq(schema.issueComment.id, comment.id));
      await publishEvent(tx, {
        type: 'issue.comment_deleted',
        repositoryId: base.id,
        actorId: params.requesterId,
        payload: {
          issueId: issue.id,
          comment: { id: comment.id, body: comment.body },
        },
      });
      await this.references.forget(tx, 'comment', comment.id);
      await forgetEdits(tx, 'issue_comment', [comment.id]);
      await tx
        .update(schema.issue)
        .set({
          commentCount: sql`greatest(${schema.issue.commentCount} - 1, 0)`,
          updatedAt: new Date(),
        })
        .where(eq(schema.issue.id, issue.id));
    });

    return { deleted: true };
  }

  async getTimeline(params: IssueRef) {
    const { issue } = await this.load(params);

    const [comments, events, reviews, mentions] = await Promise.all([
      this.db
        .select({
          kind: sql<'comment'>`'comment'`,
          ...commentColumnsWithAuthor,
          authorImage: schema.user.image,
        })
        .from(schema.issueComment)
        .innerJoin(
          schema.user,
          eq(schema.user.id, schema.issueComment.authorId),
        )
        .where(eq(schema.issueComment.issueId, issue.id)),
      this.eventRows(eq(schema.issueEvent.issueId, issue.id)).then((rows) =>
        this.withReadableSources(rows, issue.repositoryId, params.requesterId),
      ),
      selectReviews(
        this.db,
        and(
          eq(schema.pullRequest.issueId, issue.id),
          isNotNull(schema.pullRequestReview.submittedAt),
          notReplyOnly,
        ),
      ),
      this.references.mentionsOf(
        issue.id,
        params.requesterId ? { userId: params.requesterId } : null,
      ),
    ]);

    const timeline = [
      ...comments,
      ...events,
      ...reviews,
      ...mentions.map((mention) => ({
        kind: 'reference' as const,
        ...mention,
      })),
    ].sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );

    return { timeline };
  }

  /** The repository's issue events, newest first; the same item shape as getTimeline's events. */
  async listRepositoryEvents({
    username,
    repo,
    requesterId,
    page,
    perPage,
    types,
  }: {
    username: string;
    repo: string;
    requesterId?: string;
    page: number;
    perPage: number;
    /** Only events of these types, so a page is cut from what the caller shows. */
    types?: IssueEventType[];
  }) {
    const repository = await this.access.authorize({
      username,
      repo,
      requesterId,
      operation: 'read',
    });
    const where = and(
      eq(schema.issue.repositoryId, repository.id),
      types ? inArray(schema.issueEvent.type, types) : undefined,
    );
    const [rows, [counted]] = await Promise.all([
      this.eventRows(where)
        .orderBy(desc(schema.issueEvent.createdAt), desc(schema.issueEvent.id))
        .limit(perPage)
        .offset((page - 1) * perPage),
      this.db
        .select({ total: count() })
        .from(schema.issueEvent)
        .innerJoin(schema.issue, eq(schema.issue.id, schema.issueEvent.issueId))
        .where(where),
    ]);
    const events = await this.withReadableSources(
      rows,
      repository.id,
      requesterId,
    );
    return {
      events,
      /** Every event the filter matches, not just this page's. */
      total: counted?.total ?? 0,
      issueNumbers: new Map(
        rows.map((row) => [row.event.issueId, row.issueNumber]),
      ),
    };
  }

  /** One issue event by its numeric id, on an issue of this repository. */
  async getEvent({
    username,
    repo,
    requesterId,
    numericId,
  }: {
    username: string;
    repo: string;
    requesterId?: string;
    numericId: number;
  }) {
    const repository = await this.access.authorize({
      username,
      repo,
      requesterId,
      operation: 'read',
    });
    const [row] = await this.eventRows(
      and(
        eq(schema.issue.repositoryId, repository.id),
        eq(schema.issueEvent.numericId, numericId),
      ),
    );
    if (!row) throw new IssueEventNotFoundError();
    const [event] = await this.withReadableSources(
      [row],
      repository.id,
      requesterId,
    );
    return { event: event!, issueNumber: row.issueNumber };
  }

  /** Issue events matching `where`, each with what Ghost's timeline and GitHub's views show of it. */
  private eventRows(where: SQL | undefined) {
    return this.db
      .select({
        kind: sql<'event'>`'event'`,
        id: schema.issueEvent.id,
        numericId: schema.issueEvent.numericId,
        createdAt: isoTimestamp(schema.issueEvent.createdAt),
        issueNumber: schema.issue.number,
        // A closing commit names no issue; the reference that made it close this one knows where it was pushed. With that repository deleted the reference is gone, and '' reads as one nobody can.
        sourceRepositoryId: sql<
          string | null
        >`case when ${schema.issueEvent.type} = 'closed' and ${schema.issueEvent.sourceIssueId} is null and ${schema.issueEvent.commitSha} is not null then coalesce((select ${schema.issueReference.sourceRepositoryId} from ${schema.issueReference} where ${schema.issueReference.sourceType} = 'commit' and ${schema.issueReference.sourceId} = ${schema.issueEvent.commitSha} and ${schema.issueReference.targetIssueId} = ${schema.issueEvent.issueId}), '') else ${eventSource.repositoryId} end`,
        event: {
          id: schema.issueEvent.id,
          issueId: schema.issueEvent.issueId,
          type: schema.issueEvent.type,
          actorId: schema.issueEvent.actorId,
          actorUsername: sql<string>`coalesce(${schema.user.username}, '')`,
          actorName: schema.user.name,
          actorImage: schema.user.image,
          labelName: schema.issueEvent.labelName,
          assigneeUsername: schema.issueEvent.assigneeUsername,
          assigneeName: nameOfUsername(schema.issueEvent.assigneeUsername),
          oldTitle: schema.issueEvent.oldTitle,
          newTitle: schema.issueEvent.newTitle,
          commitSha: schema.issueEvent.commitSha,
          beforeSha: schema.issueEvent.beforeSha,
          commitMessage: schema.issueEvent.commitMessage,
          commitAuthorName: schema.issueEvent.commitAuthorName,
          requestedReviewerUsername:
            schema.issueEvent.requestedReviewerUsername,
          requestedReviewerName: nameOfUsername(
            schema.issueEvent.requestedReviewerUsername,
          ),
          requestedTeamSlug: schema.issueEvent.requestedTeamSlug,
          sourceIssueId: schema.issueEvent.sourceIssueId,
          // `owner/repo`, so a pull request in another repository that closed this one still links
          sourceRepository: sql<
            string | null
          >`${repositoryFullNameOf(eventSourceOwner, eventSourceOrganization, eventSourceRepository)}`,
          sourceNumber: eventSource.number,
          details: sql<{
            violations?: Violation[];
            stackId?: string;
            stackNumber?: number;
            stackNumericId?: number;
            from?: string;
            to?: string;
            ref?: string;
          } | null>`${schema.issueEvent.details}`,
          createdAt: isoTimestamp(schema.issueEvent.createdAt),
        },
      })
      .from(schema.issueEvent)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.issueEvent.issueId))
      .leftJoin(schema.user, eq(schema.user.id, schema.issueEvent.actorId))
      .leftJoin(
        eventSource,
        eq(eventSource.id, schema.issueEvent.sourceIssueId),
      )
      .leftJoin(
        eventSourceRepository,
        eq(eventSourceRepository.id, eventSource.repositoryId),
      )
      .leftJoin(
        eventSourceOwner,
        eq(eventSourceOwner.id, eventSourceRepository.ownerId),
      )
      .leftJoin(
        eventSourceOrganization,
        eq(eventSourceOrganization.id, eventSourceRepository.organizationId),
      )
      .where(where)
      .$dynamic();
  }

  /** Leaves out what closed an issue when the requester cannot read where it is: a pull request or a commit in another repository, maybe a private one. `sourceReadable` tells that apart from nothing having closed it; the timeline row keeps its own shape. */
  private async withReadableSources<
    Row extends {
      kind: 'event';
      id: string;
      numericId: number;
      createdAt: string;
      sourceRepositoryId: string | null;
      event: object;
    },
  >(rows: Row[], repositoryId: string, requesterId?: string) {
    const others = [
      ...new Set(
        rows
          .map((row) => row.sourceRepositoryId)
          .filter((id): id is string => id !== null && id !== repositoryId),
      ),
    ];
    const readable = new Set([
      repositoryId,
      ...(
        await Promise.all(
          others.map((id) =>
            this.access.authorizeById({ repositoryId: id, requesterId }).then(
              () => id,
              () => null,
            ),
          ),
        )
      ).filter((id): id is string => id !== null),
    ]);
    return rows.map(
      ({ kind, id, numericId, createdAt, sourceRepositoryId, event }) => {
        const sourceReadable =
          sourceRepositoryId === null || readable.has(sourceRepositoryId);
        return {
          kind,
          id,
          numericId,
          createdAt,
          event: {
            ...(event as Row['event']),
            ...(!sourceReadable && {
              sourceIssueId: null,
              sourceRepository: null,
              sourceNumber: null,
              commitSha: null,
            }),
            sourceReadable,
          },
        };
      },
    );
  }

  async listLabels(params: {
    username: string;
    repo: string;
    requesterId?: string;
  }) {
    const repository = await this.access.authorize(params);
    const labels = await this.db
      .select(labelColumns)
      .from(schema.label)
      .where(eq(schema.label.repositoryId, repository.id))
      .orderBy(asc(schema.label.name));
    return { labels };
  }

  async createLabel(params: {
    username: string;
    repo: string;
    requesterId: string;
    body: { name: string; description?: string; color: string };
  }) {
    const repository = await this.access.authorize({
      ...params,
      operation: 'write',
    });
    const { name } = params.body;
    if (!LABEL_NAME.test(name)) throw new InvalidLabelNameError(name);
    const [existing] = await this.db
      .select({ id: schema.label.id })
      .from(schema.label)
      .where(
        and(
          eq(schema.label.repositoryId, repository.id),
          sameName(schema.label.name, name),
        ),
      );
    if (existing) throw new LabelAlreadyExistsError(name);

    return this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(schema.label)
        .values({
          repositoryId: repository.id,
          name,
          description: params.body.description,
          color: params.body.color.toLowerCase(),
        })
        .returning(labelColumns);
      await publishEvent(tx, {
        type: 'label.created',
        repositoryId: repository.id,
        actorId: params.requesterId,
        payload: { labelId: created.id },
      });
      return created;
    });
  }

  async updateLabel(params: {
    username: string;
    repo: string;
    requesterId: string;
    labelId: string;
    body: { name?: string; description?: string | null; color?: string };
  }) {
    const repository = await this.access.authorize({
      ...params,
      operation: 'write',
    });
    const [label] = await this.db
      .select()
      .from(schema.label)
      .where(
        and(
          eq(schema.label.id, params.labelId),
          eq(schema.label.repositoryId, repository.id),
        ),
      );
    if (!label) throw new LabelNotFoundError(params.labelId);

    const { name } = params.body;
    if (name !== undefined && name !== label.name) {
      if (!LABEL_NAME.test(name)) throw new InvalidLabelNameError(name);
      const [clash] = await this.db
        .select({ id: schema.label.id })
        .from(schema.label)
        .where(
          and(
            eq(schema.label.repositoryId, repository.id),
            ne(schema.label.id, label.id),
            sameName(schema.label.name, name),
          ),
        );
      if (clash) throw new LabelAlreadyExistsError(name);
    }

    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select({
          name: schema.label.name,
          description: schema.label.description,
          color: schema.label.color,
        })
        .from(schema.label)
        .where(eq(schema.label.id, label.id))
        .for('no key update');
      if (!before) throw new LabelNotFoundError(label.id);
      const [updated] = await tx
        .update(schema.label)
        .set({
          ...(name === undefined ? {} : { name }),
          ...(params.body.description === undefined
            ? {}
            : { description: params.body.description }),
          ...(params.body.color === undefined
            ? {}
            : { color: params.body.color.toLowerCase() }),
        })
        .where(eq(schema.label.id, label.id))
        .returning(labelColumns);
      const changes = await recordEdit(tx, {
        repositoryId: repository.id,
        targetType: 'label',
        targetId: label.id,
        editorId: params.requesterId,
        before,
        after: {
          name: updated.name,
          description: updated.description,
          color: updated.color,
        },
      });
      if (changes) {
        await publishEvent(tx, {
          type: 'label.edited',
          repositoryId: repository.id,
          actorId: params.requesterId,
          payload: { labelId: label.id, changes },
        });
      }
      return updated;
    });
  }

  async deleteLabel(params: {
    username: string;
    repo: string;
    requesterId: string;
    labelId: string;
  }) {
    const repository = await this.access.authorize({
      ...params,
      operation: 'write',
    });
    const [label] = await this.db
      .select()
      .from(schema.label)
      .where(
        and(
          eq(schema.label.id, params.labelId),
          eq(schema.label.repositoryId, repository.id),
        ),
      );
    if (!label) throw new LabelNotFoundError(params.labelId);
    await this.db.transaction(async (tx) => {
      await tx.delete(schema.label).where(eq(schema.label.id, label.id));
      // after the delete, which waits for an edit in flight to record itself
      await forgetEdits(tx, 'label', [label.id]);
      await publishEvent(tx, {
        type: 'label.deleted',
        repositoryId: repository.id,
        actorId: params.requesterId,
        payload: {
          label: {
            id: label.id,
            name: label.name,
            description: label.description,
            color: label.color,
          },
        },
      });
    });
    return { deleted: true };
  }

  /** Full replacement of an issue's label set, like GitHub's sidebar. */
  async setIssueLabels(
    params: IssueRef & { requesterId: string; names: string[] },
  ) {
    const { issue, base } = await this.load({ ...params, operation: 'triage' });

    const names = dedupe(
      params.names.map((name) => name.trim()).filter(Boolean),
    );
    const labels = await this.resolveLabels(base.id, names);

    const current = await this.db
      .select({ labelId: schema.issueLabel.labelId })
      .from(schema.issueLabel)
      .where(eq(schema.issueLabel.issueId, issue.id));
    const currentIds = new Set(current.map((row) => row.labelId));
    const nextIds = new Set(labels.map((label) => label.id));

    const added = labels.filter((label) => !currentIds.has(label.id));
    const removedIds = [...currentIds].filter((id) => !nextIds.has(id));
    const removed =
      removedIds.length > 0
        ? await this.db
            .select({ id: schema.label.id, name: schema.label.name })
            .from(schema.label)
            .where(inArray(schema.label.id, removedIds))
        : [];

    await this.db.transaction(async (tx) => {
      await tx
        .delete(schema.issueLabel)
        .where(eq(schema.issueLabel.issueId, issue.id));
      if (labels.length > 0) {
        await tx
          .insert(schema.issueLabel)
          .values(
            labels.map((label) => ({ issueId: issue.id, labelId: label.id })),
          );
      }

      for (const label of removed) {
        await this.recordEvent(tx, issue.id, params.requesterId, 'unlabeled', {
          labelName: label.name,
        });
        await publishEvent(tx, {
          type: 'issue.unlabeled',
          repositoryId: base.id,
          actorId: params.requesterId,
          payload: { issueId: issue.id, labelId: label.id },
        });
      }
      for (const label of added) {
        await this.recordEvent(tx, issue.id, params.requesterId, 'labeled', {
          labelName: label.name,
        });
        await publishEvent(tx, {
          type: 'issue.labeled',
          repositoryId: base.id,
          actorId: params.requesterId,
          payload: {
            issueId: issue.id,
            labelId: label.id,
            addedLabelIds: added.map(({ id }) => id),
          },
        });
      }

      if (added.length > 0 || removed.length > 0) {
        await touchIssue(tx, issue.id);
      }
    });

    return { labels };
  }

  /** Full replacement of an issue's assignee set, like GitHub's sidebar. */
  async setIssueAssignees(
    params: IssueRef & { requesterId: string; usernames: string[] },
  ) {
    const { issue } = await this.load({ ...params, operation: 'triage' });

    const current = await this.db
      .select({ userId: schema.issueAssignee.userId })
      .from(schema.issueAssignee)
      .where(eq(schema.issueAssignee.issueId, issue.id));
    const currentIds = new Set(current.map((row) => row.userId));
    const users = await this.resolveAssignees(
      issue.repositoryId,
      dedupe(params.usernames.map((name) => name.trim()).filter(Boolean)),
      { issue, assigned: currentIds },
    );
    const nextIds = new Set(users.map((user) => user.id));

    const added = users.filter((user) => !currentIds.has(user.id));
    const removedIds = [...currentIds].filter((id) => !nextIds.has(id));
    const removed =
      removedIds.length > 0
        ? await this.db
            .select()
            .from(schema.user)
            .where(inArray(schema.user.id, removedIds))
        : [];

    await this.db.transaction(async (tx) => {
      await tx
        .delete(schema.issueAssignee)
        .where(eq(schema.issueAssignee.issueId, issue.id));
      if (users.length > 0) {
        await tx
          .insert(schema.issueAssignee)
          .values(
            users.map((user) => ({ issueId: issue.id, userId: user.id })),
          );
      }

      for (const user of removed) {
        await this.recordEvent(tx, issue.id, params.requesterId, 'unassigned', {
          assigneeUsername: user.username ?? '',
        });
        await publishEvent(tx, {
          type: 'issue.unassigned',
          repositoryId: issue.repositoryId,
          actorId: params.requesterId,
          payload: { issueId: issue.id, assigneeId: user.id },
        });
      }
      for (const user of added) {
        await this.recordEvent(tx, issue.id, params.requesterId, 'assigned', {
          assigneeUsername: user.username ?? '',
        });
        await publishEvent(tx, {
          type: 'issue.assigned',
          repositoryId: issue.repositoryId,
          actorId: params.requesterId,
          payload: { issueId: issue.id, assigneeId: user.id },
        });
      }

      if (added.length > 0 || removed.length > 0) {
        await touchIssue(tx, issue.id);
      }
    });

    return { assignees: users.map((user) => user.username ?? '') };
  }

  async load({ username, repo, number, requesterId, operation }: IssueRef) {
    const base = await this.access.authorize({
      username,
      repo,
      requesterId,
      operation,
    });
    const [issue] = await this.db
      .select()
      .from(schema.issue)
      .where(
        and(
          eq(schema.issue.repositoryId, base.id),
          eq(schema.issue.number, number),
        ),
      );
    if (!issue) throw new IssueNotFoundError();

    return { issue, base };
  }

  private async expandIssue(
    issueRow: Issue,
    requesterId: string | undefined,
    viewerRole: Role | null,
  ) {
    const [issue] = await this.expandIssues(
      [issueRow],
      requesterId,
      () => viewerRole,
    );
    return issue;
  }

  /** The labels on each of these issues or pull requests, by issue id; one with none has no entry. */
  async labelsOf(issueIds: string[]) {
    const rows = await this.db
      .select({ issueId: schema.issueLabel.issueId, ...labelColumns })
      .from(schema.issueLabel)
      .innerJoin(schema.label, eq(schema.label.id, schema.issueLabel.labelId))
      .where(inArray(schema.issueLabel.issueId, issueIds));
    const labels = new Map<string, LabelDTO[]>();
    for (const { issueId, ...label } of rows) {
      const list = labels.get(issueId) ?? [];
      list.push(label);
      labels.set(issueId, list);
    }
    return labels;
  }

  private async expandIssues(
    rows: Issue[],
    requesterId: string | undefined,
    viewerRoleIn: (repositoryId: string) => Role | null,
  ) {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const authorIds = [...new Set(rows.map((row) => row.authorId))];
    const closerIds = [
      ...new Set(
        rows.map((row) => row.closedById).filter((id): id is string => !!id),
      ),
    ];

    const people = {
      id: schema.user.id,
      username: schema.user.username,
      name: schema.user.name,
    };
    const [
      authors,
      closers,
      labelsByIssue,
      assigneeRows,
      viaRows,
      editRows,
      pinRows,
    ] = await Promise.all([
      this.db
        .select(people)
        .from(schema.user)
        .where(inArray(schema.user.id, authorIds)),
      closerIds.length > 0
        ? this.db
            .select(people)
            .from(schema.user)
            .where(inArray(schema.user.id, closerIds))
        : [],
      this.labelsOf(ids),
      this.db
        .select({
          issueId: schema.issueAssignee.issueId,
          username: schema.user.username,
          name: schema.user.name,
        })
        .from(schema.issueAssignee)
        .innerJoin(schema.user, eq(schema.user.id, schema.issueAssignee.userId))
        .where(inArray(schema.issueAssignee.issueId, ids)),
      this.db
        .select({
          issueId: schema.issue.id,
          viaApp: viaAppOf(schema.issue.viaAppId),
        })
        .from(schema.issue)
        .where(
          and(inArray(schema.issue.id, ids), isNotNull(schema.issue.viaAppId)),
        ),
      this.db
        .select({
          issueId: schema.issue.id,
          lastEdit: lastBodyEditOf('issue', schema.issue.id),
        })
        .from(schema.issue)
        .where(inArray(schema.issue.id, ids)),
      this.db
        .select({ issueId: schema.issuePin.issueId })
        .from(schema.issuePin)
        .where(inArray(schema.issuePin.issueId, ids)),
    ]);
    const lastEditByIssue = new Map(
      editRows.map(({ issueId, lastEdit }) => [issueId, lastEdit]),
    );
    const pinned = new Set(pinRows.map(({ issueId }) => issueId));
    const viaAppByIssue = new Map(
      viaRows.map(({ issueId, viaApp }) => [issueId, viaApp]),
    );

    const authorById = new Map(authors.map((u) => [u.id, u]));
    const closerById = new Map(closers.map((u) => [u.id, u]));
    const assigneesByIssue = new Map<string, AssigneeDTO[]>();
    for (const row of assigneeRows) {
      const list = assigneesByIssue.get(row.issueId) ?? [];
      list.push({ username: row.username ?? '', name: row.name });
      assigneesByIssue.set(row.issueId, list);
    }

    return rows.map((issueRow) => ({
      id: issueRow.id,
      repositoryId: issueRow.repositoryId,
      number: issueRow.number,
      title: issueRow.title,
      body: issueRow.body,
      state: issueRow.state,
      isPullRequest: issueRow.isPullRequest,
      pinned: pinned.has(issueRow.id),
      authorUsername: authorById.get(issueRow.authorId)?.username ?? '',
      authorName: authorById.get(issueRow.authorId)?.name ?? null,
      viaApp: viaAppByIssue.get(issueRow.id) ?? null,
      lastEdit: lastEditByIssue.get(issueRow.id) ?? null,
      closedByUsername: issueRow.closedById
        ? (closerById.get(issueRow.closedById)?.username ?? null)
        : null,
      closedByName: issueRow.closedById
        ? (closerById.get(issueRow.closedById)?.name ?? null)
        : null,
      labels: labelsByIssue.get(issueRow.id) ?? [],
      assignees: (assigneesByIssue.get(issueRow.id) ?? []).map(
        ({ username }) => username,
      ),
      assignedUsers: assigneesByIssue.get(issueRow.id) ?? [],
      commentCount: issueRow.commentCount,
      closedAt: issueRow.closedAt?.toISOString() ?? null,
      createdAt: issueRow.createdAt.toISOString(),
      updatedAt: issueRow.updatedAt.toISOString(),
      viewerCanEdit: canEditThread(
        issueRow.authorId,
        requesterId,
        viewerRoleIn(issueRow.repositoryId),
      ),
    }));
  }

  private async recordEvent(
    db: Executor,
    issueId: string,
    actorId: string,
    type: IssueEventType,
    extra: {
      labelName?: string;
      assigneeUsername?: string;
      oldTitle?: string;
      newTitle?: string;
    },
  ) {
    await db.insert(schema.issueEvent).values({
      issueId,
      actorId,
      type,
      ...extra,
    });
  }

  private labelsNamed(
    inRepositories: (repositoryId: PgColumn) => SQL | undefined,
    names: string[],
  ) {
    return this.db
      .select(labelColumns)
      .from(schema.label)
      .where(
        and(
          inRepositories(schema.label.repositoryId),
          inArray(
            sql`lower(${schema.label.name})`,
            names.map((name) => name.toLowerCase()),
          ),
        ),
      );
  }

  /** The repository's labels with these names, refusing a name it has none for. */
  async resolveLabels(repositoryId: string, names: string[]) {
    if (names.length === 0) return [];
    const rows = await this.labelsNamed(
      (column) => eq(column, repositoryId),
      names,
    );
    const found = new Set(rows.map((row) => row.name.toLowerCase()));
    const missing = names.find((name) => !found.has(name.toLowerCase()));
    if (missing) throw new LabelNotFoundError(missing);
    return rows;
  }

  /** Ids of the labels named in any of the repositories, or null when a name is in none of them, so the filter matches nothing. */
  private async labelIdsForFilter(
    inRepositories: (repositoryId: PgColumn) => SQL | undefined,
    names: string[],
  ) {
    if (names.length === 0) return [];
    const rows = await this.labelsNamed(inRepositories, names);
    const wanted = new Set(names.map((name) => name.toLowerCase()));
    if (new Set(rows.map((row) => row.name.toLowerCase())).size !== wanted.size)
      return null;
    return rows.map((row) => row.id);
  }

  /** Issues carrying a label of each of `nameCount` names; across repositories one name may be several labels, so names are counted rather than labels. */
  private issuesWithAllLabels(labelIds: string[], nameCount: number) {
    return this.db
      .select({ issueId: schema.issueLabel.issueId })
      .from(schema.issueLabel)
      .innerJoin(schema.label, eq(schema.label.id, schema.issueLabel.labelId))
      .where(inArray(schema.issueLabel.labelId, labelIds))
      .groupBy(schema.issueLabel.issueId)
      .having(sql`count(distinct lower(${schema.label.name})) = ${nameCount}`);
  }

  /** The accounts behind `usernames`, refusing one who may not be assigned. Whoever is assigned already stays so, though their role is gone. */
  private async resolveAssignees(
    repositoryId: string,
    usernames: string[],
    on?: {
      issue: { id: string; authorId: string };
      assigned: ReadonlySet<string>;
    },
  ) {
    const users = await Promise.all(
      usernames.map((username) => this.users.getUserByUsername(username)),
    );
    const assignable = await this.assignable(
      repositoryId,
      users.map(({ id }) => id).filter((id) => !on?.assigned.has(id)),
      on?.issue,
    );
    const refused = users.find(
      ({ id }) => !on?.assigned.has(id) && !assignable.has(id),
    );
    if (refused) throw new AssigneeNotEligibleError(refused.username ?? '');
    return users;
  }

  /** Those of `userIds` who may be assigned, as on GitHub: whoever holds a role on the repository, and on `issue` its author and commenters. */
  async assignable(
    repositoryId: string,
    userIds: string[],
    issue?: { id: string; authorId: string },
  ) {
    const [roles, commenters] = await Promise.all([
      this.access.explicitRoles(repositoryId, userIds),
      issue && userIds.length > 0
        ? this.db
            .selectDistinct({ id: schema.issueComment.authorId })
            .from(schema.issueComment)
            .where(
              and(
                eq(schema.issueComment.issueId, issue.id),
                inArray(schema.issueComment.authorId, userIds),
              ),
            )
        : [],
    ]);
    return new Set([
      ...roles.keys(),
      ...commenters.map(({ id }) => id),
      ...(issue ? [issue.authorId] : []),
    ]);
  }
}

interface IssueRef {
  username: string;
  repo: string;
  number: number;
  requesterId?: string;
  operation?: RepositoryOperation;
}

function dedupe(names: string[]) {
  return [...new Set(names)];
}
