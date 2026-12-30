import { type Database, schema } from '@ghost/db';
import { parseReferences, type Reference } from '@ghost/references';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import type {
  EventType,
  RepositoryEvent,
  StoredEvent,
} from '../../lib/events/events.js';
import { repositoryFullNameOf } from '../../lib/repositories/access/repository-access.js';
import { teamSlug } from '../../lib/organizations/team-slug.js';
import type { NotificationTemplate } from '../../mail/mail.service.js';
import type { NotificationReason } from '../../lib/notifications/email-choice.js';
import { RepositoryAccessService } from '../git/repository-access/repository-access.service.js';
import { excluded } from '../../lib/db/sql.js';
import {
  NotificationEmailsService,
  type NotificationEmail,
  type NotificationSubject,
} from './notification-emails.service.js';

// The rest reach webhooks only.
const notifyingEvents = [
  'issue.opened',
  'issue.closed',
  'issue.reopened',
  'issue.assigned',
  'issue.labeled',
  'issue.commented',
  'issue.edited',
  'issue.comment_edited',
  'pull_request.merged',
  'pull_request.reviewed',
  'pull_request.review_commented',
  'pull_request.review_requested',
  'pull_request.review_edited',
  'pull_request.review_comment_edited',
] as const satisfies readonly EventType[];

type ThreadEvent = Extract<
  RepositoryEvent,
  { type: (typeof notifyingEvents)[number] }
>;

function notifies(event: StoredEvent): event is StoredEvent & ThreadEvent {
  return (notifyingEvents as readonly string[]).includes(event.type);
}

// Long enough to read the point of a comment in the email, short enough that nobody reads a whole essay there.
const EXCERPT_LENGTH = 1000;

// GitHub's limit too: one comment cannot page a whole user base.
const MAX_MENTIONS = 50;

const STATES = {
  'issue.closed': 'closed',
  'issue.reopened': 'reopened',
  'pull_request.merged': 'merged',
} as const;

type Thread = NonNullable<Awaited<ReturnType<NotifierService['loadThread']>>>;

type Activity = {
  /** Text whose `@user` and `@org/team` mentions notify, and subscribe, whoever they name. */
  text: string | null;
  /** Set for an edit, to the text it replaced: only the mentions it added notify, and nobody following the thread hears of it. */
  replaced?: string | null;
  assigneeIds: string[];
  reviewRequestedIds: string[];
  /** Whether the actor joined the conversation, and so subscribes to it. */
  participates: boolean;
  /** Set when a label was added, which only watches filtered to it hear about. */
  labelId?: string;
  template: NotificationTemplate;
  context: Record<string, unknown>;
};

@Injectable()
export class NotifierService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: RepositoryAccessService,
    private readonly emails: NotificationEmailsService,
  ) {}

  async handle(event: StoredEvent) {
    if (event.type === 'release.published') {
      await this.releasePublished(event, event.payload.releaseId);
      return;
    }
    if (!notifies(event)) return;
    const thread = await this.loadThread(event.payload.issueId);
    if (!thread) return;
    const activity = await this.activityOf(event, thread);
    if (!activity) return;

    const recipients = await this.recipientsOf(event, thread, activity);
    const about = {
      issueId: thread.id,
      releaseId: null,
      repositoryId: thread.repositoryId,
      organizationId: thread.organizationId,
    };
    // a title is user input, and a line break in a header would start a new one
    const title = thread.title.replace(/[\r\n]+/g, ' ');
    await this.notify(event, about, recipients, {
      template: activity.template,
      subject: (reason, actor) =>
        reason === 'review_requested'
          ? `@${actor} requested your review on: ${title} (#${thread.number})`
          : `[${thread.repository}] ${title} (#${thread.number})`,
      context: {
        ...activity.context,
        repository: thread.repository,
        number: thread.number,
        title: thread.title,
        isPullRequest: thread.isPullRequest,
        path: `/${thread.repository}/${thread.isPullRequest ? 'pull' : 'issues'}/${thread.number}`,
      },
    });
  }

  /** Fills the inbox, then emails whoever wants it. */
  private async notify(
    event: StoredEvent,
    about: NotificationSubject,
    recipients: Map<string, NotificationReason>,
    email: NotificationEmail,
  ) {
    if (recipients.size === 0) return;
    await this.db
      .insert(schema.notification)
      .values(
        [...recipients].map(([userId, reason]) => ({
          userId,
          issueId: about.issueId,
          releaseId: about.releaseId,
          reason,
          eventType: event.type,
          actorId: event.actorId,
        })),
      )
      .onConflictDoUpdate({
        target: [
          schema.notification.userId,
          about.issueId
            ? schema.notification.issueId
            : schema.notification.releaseId,
        ],
        set: {
          reason: excluded(schema.notification.reason),
          eventType: excluded(schema.notification.eventType),
          actorId: excluded(schema.notification.actorId),
          unread: true,
          updatedAt: sql`now()`,
        },
      });
    await this.emails.send(event, about, recipients, email);
  }

  /** Goes to whoever watches the repository's releases. A release that is gone or back to a draft by now notifies nobody. */
  private async releasePublished(event: StoredEvent, releaseId: string) {
    const [release] = await this.db
      .select({
        tagName: schema.release.tagName,
        title: sql<string>`coalesce(${schema.release.name}, ${schema.release.tagName})`,
        body: schema.release.body,
        repositoryId: schema.release.repositoryId,
        organizationId: schema.repository.organizationId,
        repository: repositoryFullNameOf(
          schema.user,
          schema.organization,
          schema.repository,
        ),
      })
      .from(schema.release)
      .innerJoin(
        schema.repository,
        eq(schema.repository.id, schema.release.repositoryId),
      )
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .leftJoin(
        schema.organization,
        eq(schema.organization.id, schema.repository.organizationId),
      )
      .where(
        and(
          eq(schema.release.id, releaseId),
          eq(schema.release.isDraft, false),
        ),
      );
    if (!release) return;

    const watchers = await this.db
      .select({ userId: schema.repositoryWatch.userId })
      .from(schema.repositoryWatch)
      .where(
        and(
          eq(schema.repositoryWatch.repositoryId, release.repositoryId),
          sql`(${schema.repositoryWatch.level} = 'all' or (${schema.repositoryWatch.level} = 'custom' and 'releases' = any(${schema.repositoryWatch.activities})))`,
        ),
      );
    const recipients = new Map<string, NotificationReason>();
    for (const { userId } of watchers) {
      if (
        userId !== event.actorId &&
        (await this.access.canRead(release.repositoryId, userId))
      )
        recipients.set(userId, 'watching');
    }
    const title = release.title.replace(/[\r\n]+/g, ' ');
    await this.notify(
      event,
      {
        issueId: null,
        releaseId,
        repositoryId: release.repositoryId,
        organizationId: release.organizationId,
      },
      recipients,
      {
        template: 'release-published',
        subject: () => `[${release.repository}] Release: ${title}`,
        context: {
          repository: release.repository,
          tagName: release.tagName,
          title: release.title,
          body: release.body && excerpt(release.body),
          path: `/${release.repository}/releases/tag/${encodeURIComponent(release.tagName)}`,
        },
      },
    );
  }

  private async loadThread(issueId: string) {
    const [thread] = await this.db
      .select({
        id: schema.issue.id,
        number: schema.issue.number,
        title: schema.issue.title,
        body: schema.issue.body,
        isPullRequest: schema.issue.isPullRequest,
        authorId: schema.issue.authorId,
        repositoryId: schema.issue.repositoryId,
        organizationId: schema.repository.organizationId,
        repository: repositoryFullNameOf(
          schema.user,
          schema.organization,
          schema.repository,
        ),
      })
      .from(schema.issue)
      .innerJoin(
        schema.repository,
        eq(schema.repository.id, schema.issue.repositoryId),
      )
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .leftJoin(
        schema.organization,
        eq(schema.organization.id, schema.repository.organizationId),
      )
      .where(eq(schema.issue.id, issueId));
    return thread;
  }

  /** Null when what the event points at is gone, such as a comment deleted before its event was handled. */
  private async activityOf(
    event: ThreadEvent,
    thread: Thread,
  ): Promise<Activity | null> {
    switch (event.type) {
      case 'issue.opened': {
        const assignees = await this.db
          .select({ userId: schema.issueAssignee.userId })
          .from(schema.issueAssignee)
          .where(eq(schema.issueAssignee.issueId, thread.id));
        return {
          text: thread.body,
          assigneeIds: assignees.map((row) => row.userId),
          reviewRequestedIds: [],
          participates: true,
          template: 'thread-opened',
          context: { body: thread.body && excerpt(thread.body) },
        };
      }
      case 'issue.commented': {
        const [comment] = await this.db
          .select({ body: schema.issueComment.body })
          .from(schema.issueComment)
          .where(eq(schema.issueComment.id, event.payload.commentId));
        if (!comment) return null;
        return {
          text: comment.body,
          assigneeIds: [],
          reviewRequestedIds: [],
          participates: true,
          template: 'thread-comment',
          context: { body: excerpt(comment.body), file: null },
        };
      }
      case 'pull_request.review_commented': {
        const [comment] = await this.db
          .select({
            body: schema.pullRequestReviewComment.body,
            path: schema.pullRequestReviewComment.path,
          })
          .from(schema.pullRequestReviewComment)
          .where(
            eq(schema.pullRequestReviewComment.id, event.payload.commentId),
          );
        if (!comment) return null;
        return {
          text: comment.body,
          assigneeIds: [],
          reviewRequestedIds: [],
          participates: true,
          template: 'thread-comment',
          context: { body: excerpt(comment.body), file: comment.path },
        };
      }
      case 'pull_request.reviewed': {
        const [review] = await this.db
          .select({
            state: schema.pullRequestReview.state,
            body: schema.pullRequestReview.body,
          })
          .from(schema.pullRequestReview)
          .where(eq(schema.pullRequestReview.id, event.payload.reviewId));
        if (!review) return null;
        const comments = await this.db
          .select({ body: schema.pullRequestReviewComment.body })
          .from(schema.pullRequestReviewComment)
          .where(
            eq(
              schema.pullRequestReviewComment.reviewId,
              event.payload.reviewId,
            ),
          );
        return {
          text: [review.body, ...comments.map((comment) => comment.body)].join(
            '\n\n',
          ),
          assigneeIds: [],
          reviewRequestedIds: [],
          participates: true,
          template: 'thread-review',
          context: {
            state: review.state,
            body: review.body && excerpt(review.body),
            commentCount: comments.length,
          },
        };
      }
      case 'issue.edited':
      case 'issue.comment_edited':
      case 'pull_request.review_edited':
      case 'pull_request.review_comment_edited': {
        const { body } = event.payload.changes;
        if (typeof body?.to !== 'string') return null;
        return {
          text: body.to,
          replaced: typeof body.from === 'string' ? body.from : null,
          assigneeIds: [],
          reviewRequestedIds: [],
          participates: false,
          template: 'thread-comment',
          context: { body: excerpt(body.to), file: null, edited: true },
        };
      }
      case 'issue.labeled': {
        const [label] = await this.db
          .select({ name: schema.label.name })
          .from(schema.label)
          .where(eq(schema.label.id, event.payload.labelId));
        if (!label) return null;
        return {
          text: null,
          labelId: event.payload.labelId,
          assigneeIds: [],
          reviewRequestedIds: [],
          participates: false,
          template: 'thread-labeled',
          context: { label: label.name },
        };
      }
      case 'issue.assigned': {
        const [assignee] = await this.db
          .select({ username: schema.user.username })
          .from(schema.user)
          .where(eq(schema.user.id, event.payload.assigneeId));
        if (!assignee) return null;
        return {
          text: null,
          assigneeIds: [event.payload.assigneeId],
          reviewRequestedIds: [],
          participates: false,
          template: 'thread-assigned',
          context: { assignee: assignee.username },
        };
      }
      case 'pull_request.review_requested': {
        const { requestedUserId, requestedTeamId } = event.payload;
        if (requestedUserId) {
          const [reviewer] = await this.db
            .select({ username: schema.user.username })
            .from(schema.user)
            .where(eq(schema.user.id, requestedUserId));
          if (!reviewer) return null;
          return {
            text: null,
            assigneeIds: [],
            reviewRequestedIds: [requestedUserId],
            participates: false,
            template: 'thread-review-requested',
            context: { reviewer: reviewer.username },
          };
        }
        if (!requestedTeamId) return null;
        const [team] = await this.db
          .select({ name: schema.team.name })
          .from(schema.team)
          .where(eq(schema.team.id, requestedTeamId));
        if (!team) return null;
        const members = await this.db
          .select({ userId: schema.teamMember.userId })
          .from(schema.teamMember)
          .where(eq(schema.teamMember.teamId, requestedTeamId));
        return {
          text: null,
          assigneeIds: [],
          reviewRequestedIds: members
            .map((member) => member.userId)
            .filter((userId) => userId !== thread.authorId),
          participates: false,
          template: 'thread-review-requested',
          context: { reviewer: team.name },
        };
      }
      case 'issue.closed':
      case 'issue.reopened':
      case 'pull_request.merged':
        return {
          text: null,
          assigneeIds: [],
          reviewRequestedIds: [],
          participates: false,
          template: 'thread-state',
          context: { state: STATES[event.type] },
        };
    }
  }

  /** Everyone to notify, each with the most specific reason that applies. Nobody hears about their own activity, or about a repository they ignore or can no longer read. */
  private async recipientsOf(
    event: ThreadEvent,
    thread: Thread,
    activity: Activity,
  ) {
    const direct = new Map<string, NotificationReason>();
    for (const userId of activity.assigneeIds) direct.set(userId, 'assigned');
    for (const userId of activity.reviewRequestedIds) {
      if (!direct.has(userId)) direct.set(userId, 'review_requested');
    }
    const mentions = await this.mentionsIn(activity, thread, event.actorId);
    for (const userId of mentions.users) {
      if (!direct.has(userId)) direct.set(userId, 'mentioned');
    }
    for (const userId of mentions.teams) {
      if (!direct.has(userId)) direct.set(userId, 'team_mentioned');
    }
    // mentioning someone who cannot read the thread must neither notify nor subscribe them
    for (const userId of direct.keys()) {
      if (!(await this.access.canRead(thread.repositoryId, userId))) {
        direct.delete(userId);
      }
    }

    const joining = [...direct.keys()];
    if (activity.participates && event.actorId) joining.push(event.actorId);
    if (joining.length > 0) {
      await this.db
        .insert(schema.issueSubscription)
        .values(
          joining.map((userId) => ({
            userId,
            issueId: thread.id,
            subscribed: true,
            participating: true,
          })),
        )
        .onConflictDoUpdate({
          target: [
            schema.issueSubscription.userId,
            schema.issueSubscription.issueId,
          ],
          set: { participating: true },
          setWhere: eq(schema.issueSubscription.participating, false),
        });
    }

    await this.liftMutes(event, thread, [...direct.keys()]);

    const kind = thread.isPullRequest ? 'pull_requests' : 'issues';
    const filter = sql`from ${schema.repositoryWatchLabel} f where f.user_id = ${schema.repositoryWatch.userId} and f.repository_id = ${schema.repositoryWatch.repositoryId}`;
    const matching = sql`select min(f.label_id) from ${schema.repositoryWatchLabel} f join ${schema.issueLabel} l on l.label_id = f.label_id and l.issue_id = ${thread.id} where f.user_id = ${schema.repositoryWatch.userId} and f.repository_id = ${schema.repositoryWatch.repositoryId}`;
    const custom = sql`${schema.repositoryWatch.level} = 'custom' and ${kind} = any(${schema.repositoryWatch.activities})`;
    const [followers, watches] = await Promise.all([
      this.db
        .select({
          userId: schema.issueSubscription.userId,
          hears: sql<boolean>`${schema.issueSubscription.subscribed} and ${schema.issueSubscription.mute} is null or ${schema.issueSubscription.subscribed} and ${schema.issueSubscription.mute} = 'date' and ${schema.issueSubscription.mutedUntil} <= now()`,
        })
        .from(schema.issueSubscription)
        .where(eq(schema.issueSubscription.issueId, thread.id)),
      this.db
        .select({
          userId: schema.repositoryWatch.userId,
          level: schema.repositoryWatch.level,
          // Several labels added at once are an event each; only the first that matches counts, or each would send an email.
          hears: activity.labelId
            ? sql<boolean>`${custom} and coalesce((${matching}) = ${activity.labelId}, false)`
            : sql<boolean>`${schema.repositoryWatch.level} = 'all' or (${custom} and (not exists (select 1 ${filter}) or (${matching}) is not null))`,
        })
        .from(schema.repositoryWatch)
        .where(eq(schema.repositoryWatch.repositoryId, thread.repositoryId)),
    ]);

    // an edit is news only to those it newly mentions
    const isEdit = activity.replaced !== undefined;
    const ignoring = new Set(
      watches.filter((row) => row.level === 'ignore').map((row) => row.userId),
    );
    const indirect = new Map<string, NotificationReason>();
    if (!isEdit) {
      for (const { userId, hears } of watches) {
        if (hears) indirect.set(userId, 'watching');
      }
      // a thread's own subscription, unsubscribing and muting included, decides over watching
      for (const { userId, hears } of followers) {
        indirect.delete(userId);
        if (hears && !activity.labelId) {
          indirect.set(
            userId,
            userId === thread.authorId ? 'author' : 'subscribed',
          );
        }
      }
    }

    const recipients = new Map(direct);
    // ponytail: one access query per indirect recipient, batch them if threads with hundreds of subscribers show up
    for (const [userId, reason] of indirect) {
      if (
        !recipients.has(userId) &&
        (await this.access.canRead(thread.repositoryId, userId))
      ) {
        recipients.set(userId, reason);
      }
    }
    for (const userId of ignoring) recipients.delete(userId);
    if (event.actorId) recipients.delete(event.actorId);
    return recipients;
  }

  /** `@org/team` counts only for the repository's own organization, and only from one of its members, so nobody can page a whole team from outside. */
  private async mentionsIn(
    { text, replaced }: Activity,
    thread: Thread,
    actorId: string | null,
  ) {
    const nameOf = (reference: Reference) =>
      reference.kind === 'mention'
        ? reference.username
        : reference.kind === 'team'
          ? `${reference.organization}/${reference.team}`
          : null;
    const already = new Set(parseReferences(replaced ?? '').map(nameOf));
    const references = parseReferences(text ?? '').filter(
      (reference) => !already.has(nameOf(reference)),
    );
    const usernames = references
      .flatMap((reference) =>
        reference.kind === 'mention' ? [reference.username] : [],
      )
      .slice(0, MAX_MENTIONS);
    const teamNames = references
      .flatMap((reference) => (reference.kind === 'team' ? [reference] : []))
      .slice(0, MAX_MENTIONS);

    const users = usernames.length
      ? await this.db
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(inArray(schema.user.username, usernames))
      : [];

    let teams: string[] = [];
    if (teamNames.length > 0 && thread.organizationId && actorId) {
      const [organization] = await this.db
        .select({ slug: schema.organization.slug })
        .from(schema.organization)
        .innerJoin(
          schema.member,
          and(
            eq(schema.member.organizationId, schema.organization.id),
            eq(schema.member.userId, actorId),
          ),
        )
        .where(eq(schema.organization.id, thread.organizationId));
      const wanted = new Set(
        teamNames
          .filter((team) => team.organization === organization?.slug)
          .map((team) => team.team),
      );
      if (wanted.size > 0) {
        const members = await this.db
          .select({ userId: schema.teamMember.userId, team: schema.team.name })
          .from(schema.team)
          .innerJoin(
            schema.teamMember,
            eq(schema.teamMember.teamId, schema.team.id),
          )
          .where(eq(schema.team.organizationId, thread.organizationId));
        teams = members
          .filter((member) => wanted.has(teamSlug(member.team)))
          .map((member) => member.userId);
      }
    }

    return { users: users.map((user) => user.id), teams };
  }

  /** Ends the mutes this event was awaited by, before it looks for who to notify. */
  private async liftMutes(
    event: ThreadEvent,
    thread: Thread,
    directIds: string[],
  ) {
    const mutes = this.db.update(schema.issueSubscription).set({ mute: null });
    if (event.type === 'issue.closed' || event.type === 'pull_request.merged') {
      await mutes.where(
        and(
          eq(schema.issueSubscription.issueId, thread.id),
          eq(schema.issueSubscription.mute, 'close'),
        ),
      );
    } else if (directIds.length > 0) {
      await mutes.where(
        and(
          eq(schema.issueSubscription.issueId, thread.id),
          inArray(schema.issueSubscription.userId, directIds),
          eq(schema.issueSubscription.mute, 'mention'),
        ),
      );
    }
  }
}

function excerpt(text: string) {
  const trimmed = text.trim();
  return trimmed.length > EXCERPT_LENGTH
    ? `${trimmed.slice(0, EXCERPT_LENGTH)}…`
    : trimmed;
}
