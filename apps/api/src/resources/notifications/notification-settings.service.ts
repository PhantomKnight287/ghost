import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, getTableColumns } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { sameName } from '../../lib/db/sql.js';
import {
  InvalidQuietHoursError,
  NotificationAddressError,
} from '../../lib/notifications/notifications.errors.js';
import { OrganizationNotFoundError } from '../../lib/organizations/organization.errors.js';
import type {
  ListNotificationAddressesResponseDTO,
  NotificationSettingsDTO,
  UpdateNotificationSettingsRequestDTO,
} from './dto/notification-settings.dto.js';

const { userId: _, ...settingColumns } = getTableColumns(
  schema.notificationSettings,
);

/** An account's notification settings: what emails it, when, and at which address. */
@Injectable()
export class NotificationSettingsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async get(userId: string): Promise<NotificationSettingsDTO> {
    const [settings] = await this.db
      .select(settingColumns)
      .from(schema.notificationSettings)
      .where(eq(schema.notificationSettings.userId, userId));
    return settings ?? schema.defaultNotificationSettings;
  }

  /** Changes what is given and leaves the rest. */
  async update(
    userId: string,
    changes: UpdateNotificationSettingsRequestDTO,
  ): Promise<NotificationSettingsDTO> {
    const { quietStart, quietEnd } = changes;
    const setsQuiet = quietStart !== undefined || quietEnd !== undefined;
    const isRange =
      typeof quietStart === 'number' &&
      typeof quietEnd === 'number' &&
      quietStart !== quietEnd;
    if (setsQuiet && !isRange && !(quietStart === null && quietEnd === null))
      throw new InvalidQuietHoursError();
    const [settings] = await this.db
      .insert(schema.notificationSettings)
      .values({ userId, ...changes })
      .onConflictDoUpdate({
        target: schema.notificationSettings.userId,
        set: { userId, ...changes },
      })
      .returning(settingColumns);
    return settings;
  }

  async addresses(
    userId: string,
  ): Promise<ListNotificationAddressesResponseDTO> {
    const addresses = await this.db
      .select({
        organization: schema.organization.slug,
        organizationName: schema.organization.name,
        emailId: schema.notificationAddress.emailId,
      })
      .from(schema.member)
      .innerJoin(
        schema.organization,
        eq(schema.organization.id, schema.member.organizationId),
      )
      .leftJoin(
        schema.notificationAddress,
        and(
          eq(schema.notificationAddress.userId, schema.member.userId),
          eq(
            schema.notificationAddress.organizationId,
            schema.member.organizationId,
          ),
        ),
      )
      .where(eq(schema.member.userId, userId))
      .orderBy(asc(schema.organization.name));
    return { addresses };
  }

  async setAddress(userId: string, slug: string, emailId: string | null) {
    const [organization] = await this.db
      .select({ id: schema.organization.id })
      .from(schema.organization)
      .innerJoin(
        schema.member,
        and(
          eq(schema.member.organizationId, schema.organization.id),
          eq(schema.member.userId, userId),
        ),
      )
      .where(sameName(schema.organization.slug, slug));
    if (!organization) throw new OrganizationNotFoundError(slug);

    if (emailId === null) {
      await this.db
        .delete(schema.notificationAddress)
        .where(
          and(
            eq(schema.notificationAddress.userId, userId),
            eq(schema.notificationAddress.organizationId, organization.id),
          ),
        );
      return;
    }
    const [address] = await this.db
      .select({ id: schema.userEmail.id })
      .from(schema.userEmail)
      .where(
        and(
          eq(schema.userEmail.id, emailId),
          eq(schema.userEmail.userId, userId),
          eq(schema.userEmail.verified, true),
        ),
      );
    if (!address) throw new NotificationAddressError();
    await this.db
      .insert(schema.notificationAddress)
      .values({ userId, organizationId: organization.id, emailId })
      .onConflictDoUpdate({
        target: [
          schema.notificationAddress.userId,
          schema.notificationAddress.organizationId,
        ],
        set: { emailId },
      });
  }
}
