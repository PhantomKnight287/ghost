import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, ne, type SQL, sql } from 'drizzle-orm';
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
import { isoTimestamp } from '../../lib/db/sql.js';
import {
  threadEmails,
  watchEmails,
} from '../../lib/notifications/follower-email.js';
import { keyset } from '../../lib/db/keyset.js';
import { IssuesService } from '../issues/issues.service.js';
import type {
  GetNotificationsQueryDTO,
  GetNotificationsResponseDTO,
  WatchLevel,
} from './dto/notification.dto.js';
import { NotificationNotFoundError } from '../../lib/notifications/notifications.errors.js';

const DEFAULT_PAGE_SIZE = 25;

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

    const { page, nextCursor } = list.page(
      await this.inbox(
        userId,
        and(
          query.unread ? eq(schema.notification.unread, true) : undefined,
          list.where,
        ),
      )
        .orderBy(...list.orderBy)
        .limit(list.limit),
    );
    return { notifications: page, nextCursor };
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
    const updated = await this.db
      .update(schema.notification)
      .set({ unread })
      .where(
        and(
          eq(schema.notification.id, id),
          eq(schema.notification.userId, userId),
        ),
      )
      .returning({ id: schema.notification.id });
    if (updated.length === 0) throw new NotificationNotFoundError();
  }

  async markAllRead(userId: string) {
    await this.db
      .update(schema.notification)
      .set({ unread: false })
      .where(
        and(
          eq(schema.notification.userId, userId),
          eq(schema.notification.unread, true),
        ),
      );
  }

  async getSettings(userId: string) {
    const [settings] = await this.db
      .select({ emailWatching: schema.user.emailWatching })
      .from(schema.user)
      .where(eq(schema.user.id, userId));
    return settings;
  }

  async setSettings(userId: string, settings: { emailWatching: boolean }) {
    const [saved] = await this.db
      .update(schema.user)
      .set({ emailWatching: settings.emailWatching })
      .where(eq(schema.user.id, userId))
      .returning({ emailWatching: schema.user.emailWatching });
    return saved;
  }

  async getSubscription(target: IssueRef) {
    const { issue } = await this.issues.load(target);
    return this.subscriptionTo(issue, target.requesterId);
  }

  /** An `email` left out keeps the choice made before; null goes back to following the default. */
  async setSubscription(
    target: IssueRef & { subscribed: boolean; email?: boolean | null },
  ) {
    const { issue } = await this.issues.load(target);
    const choice = {
      subscribed: target.subscribed,
      email: target.subscribed ? target.email : null,
    };
    await this.db
      .insert(schema.issueSubscription)
      .values({ userId: target.requesterId, issueId: issue.id, ...choice })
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
    return this.watchOf(repository.id, target.requesterId);
  }

  /** An `email` left out keeps the choice made before; null goes back to following the account's setting. */
  async setWatch(
    target: RepositoryRef & { level: WatchLevel; email?: boolean | null },
  ) {
    const repository = await this.authorize(target);
    const watch = and(
      eq(schema.repositoryWatch.repositoryId, repository.id),
      eq(schema.repositoryWatch.userId, target.requesterId),
    );
    if (target.level === 'participating') {
      await this.db.delete(schema.repositoryWatch).where(watch);
    } else {
      const level = target.level;
      const email = level === 'all' ? target.email : null;
      await this.db.transaction(async (tx) => {
        // Returns a row only when the level changed, so re-saving `all` starts no second watch.
        const changed = await tx
          .insert(schema.repositoryWatch)
          .values({
            userId: target.requesterId,
            repositoryId: repository.id,
            level,
            email,
          })
          .onConflictDoUpdate({
            target: [
              schema.repositoryWatch.userId,
              schema.repositoryWatch.repositoryId,
            ],
            set: { level, email },
            setWhere: ne(schema.repositoryWatch.level, level),
          })
          .returning({ level: schema.repositoryWatch.level });
        if (changed.length === 0) {
          if (email !== undefined) {
            await tx.update(schema.repositoryWatch).set({ email }).where(watch);
          }
          return;
        }
        if (level !== 'all') return;
        await publishEvent(tx, {
          type: 'watch.started',
          repositoryId: repository.id,
          actorId: target.requesterId,
          payload: {},
        });
      });
    }
    return this.watchOf(repository.id, target.requesterId);
  }

  private async subscriptionTo(
    issue: { id: string; repositoryId: string },
    userId: string,
  ) {
    const subscribed = sql<boolean>`coalesce(${schema.issueSubscription.subscribed}, false)`;
    const [subscription] = await this.db
      .select({
        subscribed,
        email: sql<boolean>`${subscribed} and ${threadEmails}`,
      })
      .from(schema.user)
      .leftJoin(
        schema.issueSubscription,
        and(
          eq(schema.issueSubscription.userId, schema.user.id),
          eq(schema.issueSubscription.issueId, issue.id),
        ),
      )
      .leftJoin(
        schema.repositoryWatch,
        and(
          eq(schema.repositoryWatch.userId, schema.user.id),
          eq(schema.repositoryWatch.repositoryId, issue.repositoryId),
        ),
      )
      .where(eq(schema.user.id, userId));
    return subscription;
  }

  private async watchOf(repositoryId: string, userId: string) {
    const level = sql<WatchLevel>`coalesce(${schema.repositoryWatch.level}::text, 'participating')`;
    const [watch] = await this.db
      .select({
        level,
        email: sql<boolean>`${level} = 'all' and ${watchEmails}`,
      })
      .from(schema.user)
      .leftJoin(
        schema.repositoryWatch,
        and(
          eq(schema.repositoryWatch.userId, schema.user.id),
          eq(schema.repositoryWatch.repositoryId, repositoryId),
        ),
      )
      .where(eq(schema.user.id, userId));
    return watch;
  }

  /** The user's notifications on threads they can still read: losing access to a repository hides what it sent them. */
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
          owner: ownerNameOf(schema.user, schema.organization),
          slug: schema.repository.slug,
        },
        thread: {
          number: schema.issue.number,
          title: schema.issue.title,
          isPullRequest: schema.issue.isPullRequest,
          state: sql<
            'open' | 'closed' | 'merged'
          >`case when ${schema.pullRequest.state} = 'merged' then 'merged' else ${schema.issue.state}::text end`,
        },
      })
      .from(schema.notification)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.notification.issueId))
      .innerJoin(
        schema.repository,
        eq(schema.repository.id, schema.issue.repositoryId),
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
        and(eq(schema.notification.userId, userId), readableBy(viewer), where),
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
