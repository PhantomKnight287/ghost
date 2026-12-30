import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { DATABASE } from '../../database/database.module.js';
import {
  autoWatch,
  autoWatchThroughTeams,
} from '../../lib/notifications/auto-watch.js';
import { publishEvent } from '../../lib/events/events.js';
import { mailConfigured } from '../../mail/mail.module.js';
import { MailService } from '../../mail/mail.service.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import {
  type CollaboratorRole,
  ownerNameOf,
} from '../../lib/repositories/access/repository-access.js';
import { UsersService } from '../../services/users/users.service.js';
import { isoTimestamp } from '../../lib/db/sql.js';
import type { CollaboratorStatus } from './dto/collaborator.dto.js';
import {
  CannotInviteOwnerError,
  CollaboratorNotFoundError,
  InvitationNotFoundError,
  RepositoryNotInOrganizationError,
  TeamNotFoundError,
} from '../../lib/collaborators/collaborators.errors.js';
import { errorMessage } from '../../lib/error-message.js';

const owner = alias(schema.user, 'owner');
const inviter = alias(schema.user, 'inviter');

// An invitation lapses a week after it was sent. The row stays, so an admin sees it lapsed and can send it again.
const expiresAt = sql`(${schema.repositoryCollaborator.createdAt} + interval '7 days')`;

interface RepositoryRef {
  username: string;
  repo: string;
  requesterId: string;
}

@Injectable()
export class CollaboratorsService {
  private readonly logger = new Logger(CollaboratorsService.name);
  private readonly mailEnabled: boolean;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: RepositoryAccessService,
    private readonly users: UsersService,
    private readonly mail: MailService,
    config: ConfigService,
  ) {
    this.mailEnabled = mailConfigured(config);
  }

  /** Accepted collaborators and pending invitations, oldest first. */
  async list(ref: RepositoryRef) {
    const repository = await this.access.authorize({
      ...ref,
      operation: 'admin',
    });
    return { collaborators: await this.rows(repository.id) };
  }

  /** Invites `collaborator`, or changes the role of someone already invited or collaborating. Only a new invitation sends an email. */
  async invite(
    ref: RepositoryRef & { collaborator: string; role: CollaboratorRole },
  ) {
    const repository = await this.access.authorize({
      ...ref,
      operation: 'admin',
    });
    const user = await this.users.getUserByUsername(ref.collaborator);
    if (!repository.organizationId && user.id === repository.ownerId) {
      throw new CannotInviteOwnerError();
    }

    // A lapsed invitation is sent again as if new, restarting its week.
    const [renewed] = await this.db
      .update(schema.repositoryCollaborator)
      .set({
        role: ref.role,
        invitedById: ref.requesterId,
        createdAt: new Date(),
      })
      .where(
        and(
          this.membership(repository.id, user.id),
          isNull(schema.repositoryCollaborator.acceptedAt),
          sql`${expiresAt} <= now()`,
        ),
      )
      .returning({ id: schema.repositoryCollaborator.id });

    const [invited] = renewed
      ? [renewed]
      : await this.db
          .insert(schema.repositoryCollaborator)
          .values({
            repositoryId: repository.id,
            userId: user.id,
            role: ref.role,
            invitedById: ref.requesterId,
          })
          .onConflictDoNothing()
          .returning({ id: schema.repositoryCollaborator.id });

    if (invited) {
      await this.notify(user, ref);
    } else {
      await this.db
        .update(schema.repositoryCollaborator)
        .set({ role: ref.role })
        .where(this.membership(repository.id, user.id));
    }

    const [collaborator] = await this.rows(repository.id, user.id);
    return collaborator;
  }

  /** Removes a collaborator or withdraws an invitation. A collaborator may also remove themselves, which is leaving. */
  async remove(ref: RepositoryRef & { collaborator: string }) {
    const user = await this.users.getUserByUsername(ref.collaborator);
    const repository = await this.access.authorize({
      username: ref.username,
      repo: ref.repo,
      requesterId: ref.requesterId,
      operation: user.id === ref.requesterId ? 'read' : 'admin',
    });

    await this.db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(schema.repositoryCollaborator)
        .where(this.membership(repository.id, user.id))
        .returning({ acceptedAt: schema.repositoryCollaborator.acceptedAt });
      if (!removed) throw new CollaboratorNotFoundError(ref.collaborator);
      // withdrawing an invitation removes nobody who was a member
      if (!removed.acceptedAt) return;
      await publishEvent(tx, {
        type: 'member.removed',
        repositoryId: repository.id,
        actorId: ref.requesterId,
        payload: { userId: user.id },
      });
    });
  }

  /** Every team in the repository's organization, with the role each holds here, if any. */
  async listTeams(ref: RepositoryRef) {
    const repository = await this.authorizeTeams(ref);
    const teams = await this.db
      .select({
        id: schema.team.id,
        name: schema.team.name,
        memberCount: schema.team.memberCount,
        role: schema.repositoryTeam.role,
      })
      .from(schema.team)
      .leftJoin(
        schema.repositoryTeam,
        and(
          eq(schema.repositoryTeam.teamId, schema.team.id),
          eq(schema.repositoryTeam.repositoryId, repository.id),
        ),
      )
      .where(eq(schema.team.organizationId, repository.organizationId))
      .orderBy(asc(schema.team.name));
    return { teams };
  }

  async setTeamRole(
    ref: RepositoryRef & { teamId: string; role: CollaboratorRole },
  ) {
    const repository = await this.authorizeTeams(ref);
    const [team] = await this.db
      .select({ id: schema.team.id })
      .from(schema.team)
      .where(
        and(
          eq(schema.team.id, ref.teamId),
          eq(schema.team.organizationId, repository.organizationId),
        ),
      );
    if (!team) throw new TeamNotFoundError();

    await this.db.transaction(async (tx) => {
      const given = await tx
        .insert(schema.repositoryTeam)
        .values({
          repositoryId: repository.id,
          teamId: team.id,
          role: ref.role,
        })
        .onConflictDoNothing()
        .returning({ teamId: schema.repositoryTeam.teamId });
      if (given.length > 0) {
        await autoWatchThroughTeams(tx, {
          teamIds: [team.id],
          repositoryId: repository.id,
        });
        return;
      }
      await tx
        .update(schema.repositoryTeam)
        .set({ role: ref.role })
        .where(
          and(
            eq(schema.repositoryTeam.repositoryId, repository.id),
            eq(schema.repositoryTeam.teamId, team.id),
          ),
        );
    });
  }

  async removeTeam(ref: RepositoryRef & { teamId: string }) {
    const repository = await this.authorizeTeams(ref);
    const removed = await this.db
      .delete(schema.repositoryTeam)
      .where(
        and(
          eq(schema.repositoryTeam.repositoryId, repository.id),
          eq(schema.repositoryTeam.teamId, ref.teamId),
        ),
      )
      .returning({ teamId: schema.repositoryTeam.teamId });
    if (removed.length === 0) throw new TeamNotFoundError();
  }

  async listInvitations(userId: string) {
    const invitations = await this.db
      .select({
        id: schema.repositoryCollaborator.id,
        repository: {
          username: sql<string>`coalesce(${ownerNameOf(owner, schema.organization)}, '')`,
          slug: schema.repository.slug,
          name: schema.repository.name,
        },
        role: schema.repositoryCollaborator.role,
        invitedByUsername: inviter.username,
        invitedByName: inviter.name,
        invitedAt: isoTimestamp(schema.repositoryCollaborator.createdAt),
        expiresAt: isoTimestamp(expiresAt),
      })
      .from(schema.repositoryCollaborator)
      .innerJoin(
        schema.repository,
        eq(schema.repository.id, schema.repositoryCollaborator.repositoryId),
      )
      .innerJoin(owner, eq(owner.id, schema.repository.ownerId))
      .leftJoin(
        schema.organization,
        eq(schema.organization.id, schema.repository.organizationId),
      )
      .leftJoin(
        inviter,
        eq(inviter.id, schema.repositoryCollaborator.invitedById),
      )
      .where(this.pendingFor(userId))
      .orderBy(asc(schema.repositoryCollaborator.createdAt));

    return { invitations };
  }

  async acceptInvitation(id: string, userId: string) {
    await this.db.transaction(async (tx) => {
      const [accepted] = await tx
        .update(schema.repositoryCollaborator)
        .set({ acceptedAt: new Date() })
        .where(
          and(
            eq(schema.repositoryCollaborator.id, id),
            this.pendingFor(userId),
          ),
        )
        .returning({
          repositoryId: schema.repositoryCollaborator.repositoryId,
        });
      if (!accepted) throw new InvitationNotFoundError();
      await publishEvent(tx, {
        type: 'member.added',
        repositoryId: accepted.repositoryId,
        actorId: userId,
        payload: { userId },
      });
      await autoWatch(tx, {
        userId,
        repositoryId: accepted.repositoryId,
        on: 'joined',
      });
    });
  }

  async declineInvitation(id: string, userId: string) {
    const declined = await this.db
      .delete(schema.repositoryCollaborator)
      .where(
        and(eq(schema.repositoryCollaborator.id, id), this.pendingFor(userId)),
      )
      .returning({ id: schema.repositoryCollaborator.id });
    if (declined.length === 0) throw new InvitationNotFoundError();
  }

  private rows(repositoryId: string, userId?: string) {
    return this.db
      .select({
        username: sql<string>`coalesce(${schema.user.username}, '')`,
        name: schema.user.name,
        image: schema.user.image,
        role: schema.repositoryCollaborator.role,
        status: sql<CollaboratorStatus>`case when ${schema.repositoryCollaborator.acceptedAt} is not null then 'accepted' when ${expiresAt} > now() then 'pending' else 'expired' end`,
        invitedAt: isoTimestamp(schema.repositoryCollaborator.createdAt),
        expiresAt: sql<
          string | null
        >`case when ${schema.repositoryCollaborator.acceptedAt} is null then ${isoTimestamp(expiresAt)} end`,
      })
      .from(schema.repositoryCollaborator)
      .innerJoin(
        schema.user,
        eq(schema.user.id, schema.repositoryCollaborator.userId),
      )
      .where(
        userId
          ? this.membership(repositoryId, userId)
          : eq(schema.repositoryCollaborator.repositoryId, repositoryId),
      )
      .orderBy(asc(schema.repositoryCollaborator.createdAt));
  }

  private membership(repositoryId: string, userId: string) {
    return and(
      eq(schema.repositoryCollaborator.repositoryId, repositoryId),
      eq(schema.repositoryCollaborator.userId, userId),
    );
  }

  /** Invitations `userId` can still act on: neither accepted nor lapsed. */
  private pendingFor(userId: string) {
    return and(
      eq(schema.repositoryCollaborator.userId, userId),
      isNull(schema.repositoryCollaborator.acceptedAt),
      sql`${expiresAt} > now()`,
    );
  }

  private async authorizeTeams(ref: RepositoryRef) {
    const repository = await this.access.authorize({
      ...ref,
      operation: 'admin',
    });
    if (!repository.organizationId) {
      throw new RepositoryNotInOrganizationError();
    }
    return { ...repository, organizationId: repository.organizationId };
  }

  /** The invitation stands whether or not the email goes out: the invitee also finds it on their dashboard. */
  private async notify(
    user: { name: string; email: string },
    ref: RepositoryRef & { role: CollaboratorRole },
  ) {
    if (!this.mailEnabled) return;

    const sender = await this.users.getUserById(ref.requesterId);
    await this.mail
      .sendRepositoryInvitationEmail(user.email, {
        name: user.name,
        inviter: sender.username ?? sender.name,
        repository: `${ref.username}/${ref.repo}`,
        role: ref.role,
      })
      .catch((error: unknown) =>
        this.logger.warn(
          `Invitation email to ${user.email} failed: ${errorMessage(error)}`,
        ),
      );
  }
}
