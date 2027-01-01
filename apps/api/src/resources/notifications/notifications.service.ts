import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { DATABASE } from '../../database/database.module.js';
import { publishEvent } from '../../lib/events/events.js';
import {
  acceptedCollaboration,
  organizationMembership,
  ownerNameOf,
  readableBy,
} from '../../lib/repositories/access/repository-access.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import { notificationFilter } from '../../lib/notifications/notification-filter.js';
import { isoTimestamp } from '../../lib/db/sql.js';
import {
  emailDefault,
  isMuted,
  subscriptionOf,
  watchOf,
} from '../../lib/notifications/email-choice.js';
import { keyset } from '../../lib/db/keyset.js';
import { IssuesService } from '../issues/issues.service.js';
import type {
  GetNotificationsQueryDTO,
  GetNotificationsResponseDTO,
  NotificationFilterDTO,
  NotificationReleaseDTO,
  NotificationThreadDTO,
  IssueSubscriptionDTO,
  RepositoryWatchDTO,
  SetIssueSubscriptionRequestDTO,
  SetRepositoryWatchRequestDTO,
} from './dto/notification.dto.js';
import { watchHears } from '../../lib/notifications/watch-hears.js';
import {
  InvalidMuteError,
  NotificationNotFoundError,
} from '../../lib/notifications/notifications.errors.js';

const DEFAULT_PAGE_SIZE = 25;
const MAX_REPOSITORIES = 100;

const actor = alias(schema.user, 'actor');

type IssueRef = {
  username: string;
  repo: string;
  number: number;
  requesterId: string;
};
type RepositoryRef = { username: string; repo: string; requesterId: string };

/** The inbox, and what decides what lands in it: thread subscriptions and repository watching. */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: RepositoryAccessService,
    private readonly issues: IssuesService,
  ) {}

  async list(
    userId: string,
    query: GetNotificationsQueryDTO,
  ): Promise<GetNotificationsResponseDTO> {
    const list = keyset({
      cursor: query.cursor,
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      keys: {
        updatedAt: schema.notification.updatedAt,
        id: schema.notification.id,
      },
    });

    const unread = query.unread
      ? eq(schema.notification.unread, true)
      : undefined;
    // Without the repository itself, so that the one chosen can be swapped for another.
    const inbox = this.inbox(
      userId,
      and(unread, notificationFilter({ reason: query.reason })),
    ).as('inbox');
    const name = sql<string>`${inbox.repository.owner} || '/' || ${inbox.repository.slug}`;

    const [rows, repositories] = await Promise.all([
      this.inbox(userId, and(unread, notificationFilter(query), list.where))
        .orderBy(...list.orderBy)
        .limit(list.limit),
      this.db
        .select({ name, count: count() })
        .from(inbox)
        .where(isNotNull(inbox.repository.owner))
        .groupBy(name)
        .orderBy(desc(count()), name)
        .limit(MAX_REPOSITORIES),
    ]);
    const { page, nextCursor } = list.page(rows);
    return { notifications: page, nextCursor, repositories };
  }

  async unreadCount(userId: string) {
    const [row] = await this.db
      .select({ count: count() })
      .from(
        this.inbox(userId, eq(schema.notification.unread, true)).as('inbox'),
      );
    return { count: row.count };
  }

  async setUnread(userId: string, id: string, unread: boolean) {
    await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(schema.notification)
        .set({ unread })
        .where(
          and(
            eq(schema.notification.id, id),
            eq(schema.notification.userId, userId),
          ),
        )
        .returning({
          issueId: schema.notification.issueId,
          releaseId: schema.notification.releaseId,
        });
      if (!updated) throw new NotificationNotFoundError();
      if (unread) return;
      // Later activity turns the entry unread again; what was read by now must not come back in a digest with it.
      await tx
        .update(schema.heldEmail)
        .set({ settledAt: new Date() })
        .where(
          and(
            eq(schema.heldEmail.userId, userId),
            isNull(schema.heldEmail.settledAt),
            updated.issueId
              ? eq(schema.heldEmail.issueId, updated.issueId)
              : eq(schema.heldEmail.releaseId, updated.releaseId ?? ''),
          ),
        );
    });
  }

  /** Marks the whole inbox read, or what `filter` narrows it to. */
  async markAllRead(userId: string, filter: NotificationFilterDTO = {}) {
    const isNarrowed = Boolean(filter.repository ?? filter.reason);
    const inbox = this.inbox(userId, notificationFilter(filter)).as('inbox');
    await this.db.transaction(async (tx) => {
      const read = await tx
        .update(schema.notification)
        .set({ unread: false })
        .where(
          and(
            eq(schema.notification.userId, userId),
            eq(schema.notification.unread, true),
            isNarrowed
              ? inArray(
                  schema.notification.id,
                  this.db.select({ id: inbox.id }).from(inbox),
                )
              : undefined,
          ),
        )
        .returning({
          issueId: schema.notification.issueId,
          releaseId: schema.notification.releaseId,
        });
      const subjects = (ids: (string | null)[]) =>
        ids.filter((id) => id !== null);
      await tx
        .update(schema.heldEmail)
        .set({ settledAt: new Date() })
        .where(
          and(
            eq(schema.heldEmail.userId, userId),
            isNull(schema.heldEmail.settledAt),
            isNarrowed
              ? or(
                  inArray(
                    schema.heldEmail.issueId,
                    subjects(read.map(({ issueId }) => issueId)),
                  ),
                  inArray(
                    schema.heldEmail.releaseId,
                    subjects(read.map(({ releaseId }) => releaseId)),
                  ),
                )
              : undefined,
          ),
        );
    });
  }

  async getSubscription(target: IssueRef) {
    const { issue } = await this.issues.load(target);
    return this.subscriptionTo(issue, target.requesterId);
  }

  /** What is left out keeps the choice made before; null goes back to the default. Unsubscribing forgets them all. */
  async setSubscription(
    target: IssueRef,
    { subscribed, email, mute, mutedUntil }: SetIssueSubscriptionRequestDTO,
  ) {
    const until = mutedUntil ? new Date(mutedUntil) : null;
    // Written so that an unparseable date, which compares false to everything, is refused too.
    if (mute === 'date' && !(until && until > new Date()))
      throw new InvalidMuteError();
    const { issue } = await this.issues.load(target);
    const choice = subscribed
      ? {
          subscribed,
          email,
          mute,
          mutedUntil:
            mute === undefined ? undefined : mute === 'date' ? until : null,
        }
      : { subscribed, email: null, mute: null, mutedUntil: null };
    await this.db
      .insert(schema.issueSubscription)
      .values({
        userId: target.requesterId,
        issueId: issue.id,
        participating: false,
        ...choice,
      })
      .onConflictDoUpdate({
        target: [
          schema.issueSubscription.userId,
          schema.issueSubscription.issueId,
        ],
        set: choice,
      });
    return this.subscriptionTo(issue, target.requesterId);
  }

  async getWatch(target: RepositoryRef) {
    const repository = await this.authorize(target);
    return this.watchState(repository.id, target.requesterId);
  }

  /** An email choice left out stays as it was; null goes back to following the account's settings. */
  async setWatch(
    target: RepositoryRef,
    {
      level,
      email,
      emailEvents,
      activities,
      labels = [],
    }: SetRepositoryWatchRequestDTO,
  ) {
    const repository = await this.authorize(target);
    const userId = target.requesterId;
    const watch = watchOf(userId, repository.id);
    if (level === 'participating') {
      await this.db.delete(schema.repositoryWatch).where(watch);
      return this.watchState(repository.id, userId);
    }

    const filter =
      level === 'custom'
        ? await this.issues.resolveLabels(repository.id, labels)
        : [];
    const choice = {
      level,
      email: level === 'ignore' ? null : email,
      emailEvents: level === 'ignore' ? null : emailEvents,
      activities: level === 'custom' ? activities : null,
    };
    await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(schema.repositoryWatch)
        .values({ userId, repositoryId: repository.id, ...choice })
        .onConflictDoNothing()
        .returning({ level: schema.repositoryWatch.level });
      let wasWatching = false;
      if (!created) {
        const [before] = await tx
          .select({ level: schema.repositoryWatch.level })
          .from(schema.repositoryWatch)
          .where(watch)
          .for('update');
        wasWatching = before?.level !== 'ignore';
        await tx.update(schema.repositoryWatch).set(choice).where(watch);
        await tx
          .delete(schema.repositoryWatchLabel)
          .where(
            and(
              eq(schema.repositoryWatchLabel.userId, userId),
              eq(schema.repositoryWatchLabel.repositoryId, repository.id),
            ),
          );
      }
      if (filter.length > 0) {
        await tx.insert(schema.repositoryWatchLabel).values(
          filter.map((label) => ({
            userId,
            repositoryId: repository.id,
            labelId: label.id,
          })),
        );
      }
      if (level === 'ignore' || wasWatching) return;
      await publishEvent(tx, {
        type: 'watch.started',
        repositoryId: repository.id,
        actorId: userId,
        payload: {},
      });
    });
    return this.watchState(repository.id, userId);
  }

  private async subscriptionTo(
    issue: { id: string; repositoryId: string; isPullRequest: boolean },
    userId: string,
  ): Promise<IssueSubscriptionDTO> {
    const [following] = await this.db
      .select({
        subscription: schema.issueSubscription,
        watched: sql<boolean>`coalesce(${watchHears(issue)}, false)`,
        watch: schema.repositoryWatch,
        settings: schema.notificationSettings,
      })
      .from(schema.user)
      .leftJoin(
        schema.issueSubscription,
        subscriptionOf(schema.user.id, issue.id),
      )
      .leftJoin(
        schema.repositoryWatch,
        watchOf(schema.user.id, issue.repositoryId),
      )
      .leftJoin(
        schema.notificationSettings,
        eq(schema.notificationSettings.userId, schema.user.id),
      )
      .where(eq(schema.user.id, userId));
    const { subscription } = following;
    const muted = subscription && isMuted(subscription) ? subscription : null;
    return {
      subscribed: subscription?.subscribed ?? false,
      watching: !subscription && following.watched,
      email: subscription?.email ?? null,
      emailDefault: emailDefault(following),
      mute: muted?.mute ?? null,
      mutedUntil: muted?.mutedUntil?.toISOString() ?? null,
    };
  }

  private async watchState(
    repositoryId: string,
    userId: string,
  ): Promise<RepositoryWatchDTO> {
    const [[following], labels] = await Promise.all([
      this.db
        .select({
          watch: schema.repositoryWatch,
          settings: schema.notificationSettings,
        })
        .from(schema.user)
        .leftJoin(schema.repositoryWatch, watchOf(schema.user.id, repositoryId))
        .leftJoin(
          schema.notificationSettings,
          eq(schema.notificationSettings.userId, schema.user.id),
        )
        .where(eq(schema.user.id, userId)),
      this.db
        .select({ name: schema.label.name })
        .from(schema.repositoryWatchLabel)
        .innerJoin(
          schema.label,
          eq(schema.label.id, schema.repositoryWatchLabel.labelId),
        )
        .where(
          and(
            eq(schema.repositoryWatchLabel.userId, userId),
            eq(schema.repositoryWatchLabel.repositoryId, repositoryId),
          ),
        )
        .orderBy(schema.label.name),
    ]);
    const { watch, settings } = following;
    return {
      level: watch?.level ?? 'participating',
      email: watch?.email ?? null,
      emailDefault: emailDefault({ subscription: null, watch: null, settings }),
      emailEvents: watch?.emailEvents ?? null,
      activities: watch?.activities ?? null,
      labels: labels.map((label) => label.name),
    };
  }

  /** The user's notifications on threads and releases they can still read: losing access to a repository hides what it sent them. */
  private inbox(userId: string, where: SQL | undefined) {
    const viewer = { userId };
    return this.db
      .select({
        id: schema.notification.id,
        reason: schema.notification.reason,
        eventType: schema.notification.eventType,
        actorUsername: actor.username,
        actorName: actor.name,
        unread: schema.notification.unread,
        updatedAt: isoTimestamp(schema.notification.updatedAt),
        repository: {
          owner: ownerNameOf(schema.user, schema.organization).as('owner'),
          slug: schema.repository.slug,
        },
        thread: sql<NotificationThreadDTO | null>`case when ${schema.issue.id} is not null then json_build_object('number', ${schema.issue.number}, 'title', ${schema.issue.title}, 'isPullRequest', ${schema.issue.isPullRequest}, 'state', case when ${schema.pullRequest.state} = 'merged' then 'merged' else ${schema.issue.state}::text end) end`,
        release: sql<NotificationReleaseDTO | null>`case when ${schema.release.id} is not null then json_build_object('tagName', ${schema.release.tagName}, 'title', coalesce(${schema.release.name}, ${schema.release.tagName})) end`,
      })
      .from(schema.notification)
      .leftJoin(schema.issue, eq(schema.issue.id, schema.notification.issueId))
      .leftJoin(
        schema.release,
        eq(schema.release.id, schema.notification.releaseId),
      )
      .innerJoin(
        schema.repository,
        eq(
          schema.repository.id,
          sql`coalesce(${schema.issue.repositoryId}, ${schema.release.repositoryId})`,
        ),
      )
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .leftJoin(
        schema.organization,
        eq(schema.organization.id, schema.repository.organizationId),
      )
      .leftJoin(
        schema.repositoryCollaborator,
        acceptedCollaboration(schema.repository.id, viewer),
      )
      .leftJoin(
        schema.member,
        organizationMembership(schema.repository.organizationId, viewer),
      )
      .leftJoin(actor, eq(actor.id, schema.notification.actorId))
      .leftJoin(
        schema.pullRequest,
        eq(schema.pullRequest.issueId, schema.issue.id),
      )
      .where(
        and(
          eq(schema.notification.userId, userId),
          readableBy(viewer),
          // What was published may have gone back to a draft, which only writers see.
          sql`${schema.release.isDraft} is not true`,
          where,
        ),
      );
  }

  private authorize({ username, repo, requesterId }: RepositoryRef) {
    return this.access.authorize({
      username,
      repo,
      requesterId,
      operation: 'read',
    });
  }
}
