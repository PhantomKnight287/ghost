import { schema } from '@ghost/db';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const reasons = schema.notificationReason.enumValues;
const watchLevels = [
  'participating',
  ...schema.repositoryWatchLevel.enumValues,
] as const;
export type WatchLevel = (typeof watchLevels)[number];
const LEVEL_DESCRIPTION =
  '`participating` notifies about threads the viewer takes part in, `all` about every thread and release, `custom` about what `activities` and `labels` say, `ignore` about nothing, mentions included.';
const KEEPS = 'Null follows the default. Omit to keep the current choice.';
const mutes = schema.threadMute.enumValues;

export class NotificationRepositoryDTO {
  @ApiProperty({ example: 'alice' })
  @IsString()
  owner: string;

  @ApiProperty({ example: 'ghost' })
  @IsString()
  slug: string;
}

export class NotificationThreadDTO {
  @ApiProperty()
  @IsInt()
  number: number;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty()
  @IsBoolean()
  isPullRequest: boolean;

  @ApiProperty({ enum: ['open', 'closed', 'merged'] })
  @IsIn(['open', 'closed', 'merged'])
  state: 'open' | 'closed' | 'merged';
}

export class NotificationReleaseDTO {
  @ApiProperty({ example: 'v1.2.0' })
  @IsString()
  tagName: string;

  @ApiProperty({ description: 'Its name, or its tag without one.' })
  @IsString()
  title: string;
}

export class NotificationDTO {
  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty({
    enum: reasons,
    description: 'Why the viewer is notified, the most specific that applies.',
  })
  @IsIn(reasons)
  reason: (typeof reasons)[number];

  @ApiProperty({
    description: 'The latest event on the thread or release.',
    example: 'issue.commented',
  })
  @IsString()
  eventType: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Who caused the latest event.',
  })
  @IsString()
  @IsOptional()
  actorUsername: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  @IsString()
  @IsOptional()
  actorName: string | null;

  @ApiProperty()
  @IsBoolean()
  unread: boolean;

  @ApiProperty()
  @IsISO8601()
  updatedAt: string;

  @ApiProperty({ type: NotificationRepositoryDTO })
  @ValidateNested()
  @Type(() => NotificationRepositoryDTO)
  repository: NotificationRepositoryDTO;

  @ApiProperty({
    type: NotificationThreadDTO,
    nullable: true,
    description: 'Null when the notification is about a release.',
  })
  @ValidateNested()
  @Type(() => NotificationThreadDTO)
  @IsOptional()
  thread: NotificationThreadDTO | null;

  @ApiProperty({
    type: NotificationReleaseDTO,
    nullable: true,
    description: 'Null when the notification is about a thread.',
  })
  @ValidateNested()
  @Type(() => NotificationReleaseDTO)
  @IsOptional()
  release: NotificationReleaseDTO | null;
}

const REASON_FILTERS = [
  'review_requested',
  'mentioned',
  'assigned',
  'participating',
] as const;

export class NotificationFilterDTO {
  @ApiPropertyOptional({
    description: "Only one repository's notifications, as `owner/name`.",
    example: 'octocat/ghost',
  })
  @Matches(/^[^\s/]+\/[^\s/]+$/)
  @MaxLength(200)
  @IsOptional()
  repository?: string;

  @ApiPropertyOptional({
    enum: REASON_FILTERS,
    description:
      'Why the viewer was notified. `mentioned` includes mentions of their teams; `participating` covers every thread they took part in.',
  })
  @IsIn(REASON_FILTERS)
  @IsOptional()
  reason?: (typeof REASON_FILTERS)[number];
}

export class GetNotificationsQueryDTO extends NotificationFilterDTO {
  @ApiPropertyOptional({
    default: false,
    description: 'Only unread notifications.',
  })
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  @IsOptional()
  unread?: boolean;

  @ApiPropertyOptional({
    description:
      'Opaque cursor returned as `nextCursor` by the previous page. Omit for the first page.',
  })
  @IsString()
  @IsOptional()
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Page size.',
    minimum: 1,
    maximum: 100,
    default: 25,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number;
}

export class NotificationRepositoryCountDTO {
  @ApiProperty({ example: 'octocat/ghost' })
  @IsString()
  name: string;

  @ApiProperty()
  @IsInt()
  count: number;
}

export class GetNotificationsResponseDTO {
  @ApiProperty({
    type: [NotificationRepositoryCountDTO],
    description:
      'The repositories `repository` can narrow this list to, most notifications first. At most 100.',
  })
  @ValidateNested({ each: true })
  @Type(() => NotificationRepositoryCountDTO)
  repositories: NotificationRepositoryCountDTO[];

  @ApiProperty({
    type: [NotificationDTO],
    description: 'Most recently active first.',
  })
  @ValidateNested({ each: true })
  @Type(() => NotificationDTO)
  notifications: NotificationDTO[];

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  nextCursor: string | null;
}

export class UnreadCountResponseDTO {
  @ApiProperty()
  @IsInt()
  count: number;
}

export class UpdateNotificationRequestDTO {
  @ApiProperty()
  @IsBoolean()
  unread: boolean;
}

export class SetIssueSubscriptionRequestDTO {
  @ApiProperty({
    description: 'Whether activity on the thread notifies the viewer.',
  })
  @IsBoolean()
  subscribed: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    nullable: true,
    description: `Whether to email that activity as well. ${KEEPS}`,
  })
  @IsBoolean()
  @IsOptional()
  email?: boolean | null;

  @ApiPropertyOptional({
    enum: mutes,
    nullable: true,
    description: `Keeps activity out of the inbox too, until the viewer is mentioned or assigned, the thread closes, or \`mutedUntil\`. ${KEEPS}`,
  })
  @IsIn(mutes)
  @IsOptional()
  mute?: (typeof mutes)[number] | null;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When a `date` mute ends. Required with it, ignored without.',
  })
  @IsISO8601()
  @IsOptional()
  mutedUntil?: string | null;
}

export class IssueSubscriptionDTO {
  @ApiProperty({
    description: 'Whether activity on the thread notifies the viewer.',
  })
  @IsBoolean()
  subscribed: boolean;

  @ApiProperty({
    description:
      'Whether the viewer hears about the thread anyway, from watching the repository. False once they subscribe or unsubscribe, which decides over the watch.',
  })
  @IsBoolean()
  watching: boolean;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Whether that activity is emailed too. Null follows `emailDefault`.',
  })
  @IsBoolean()
  @IsOptional()
  email: boolean | null;

  @ApiProperty({
    description:
      'What the viewer’s settings, their part in the thread and their watch of the repository come to.',
  })
  @IsBoolean()
  emailDefault: boolean;

  @ApiProperty({ enum: mutes, nullable: true })
  @IsIn(mutes)
  @IsOptional()
  mute: (typeof mutes)[number] | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  @IsISO8601()
  @IsOptional()
  mutedUntil: string | null;
}

export class SetRepositoryWatchRequestDTO {
  @ApiProperty({ enum: watchLevels, description: LEVEL_DESCRIPTION })
  @IsIn(watchLevels)
  level: WatchLevel;

  @ApiPropertyOptional({
    type: Boolean,
    nullable: true,
    description: `Whether an \`all\` or \`custom\` watch emails the viewer as well. ${KEEPS}`,
  })
  @IsBoolean()
  @IsOptional()
  email?: boolean | null;

  @ApiPropertyOptional({
    enum: schema.emailEvents,
    isArray: true,
    nullable: true,
    description: `What the viewer is emailed about here, in place of their settings. ${KEEPS}`,
  })
  @IsIn(schema.emailEvents, { each: true })
  @ArrayUnique()
  @IsArray()
  @IsOptional()
  emailEvents?: (typeof schema.emailEvents)[number][] | null;

  @ApiPropertyOptional({
    enum: schema.watchActivities,
    isArray: true,
    description: 'What a `custom` watch hears about. Required with it.',
  })
  @IsIn(schema.watchActivities, { each: true })
  @ArrayUnique()
  @ArrayNotEmpty()
  @IsArray()
  @ValidateIf((body: SetRepositoryWatchRequestDTO) => body.level === 'custom')
  activities?: (typeof schema.watchActivities)[number][];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Narrows a `custom` watch to threads with one of these labels, by name. Omit for every thread. Releases carry no labels and are not narrowed.',
  })
  @IsString({ each: true })
  @ArrayMaxSize(100)
  @IsArray()
  @ValidateIf((body: SetRepositoryWatchRequestDTO) => body.labels !== undefined)
  labels?: string[];
}

export class RepositoryWatchDTO {
  @ApiProperty({ enum: watchLevels, description: LEVEL_DESCRIPTION })
  @IsIn(watchLevels)
  level: WatchLevel;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Whether watching emails the viewer as well. Null follows `emailDefault`.',
  })
  @IsBoolean()
  @IsOptional()
  email: boolean | null;

  @ApiProperty({
    description: 'Whether the viewer’s settings email what they watch.',
  })
  @IsBoolean()
  emailDefault: boolean;

  @ApiProperty({
    enum: schema.emailEvents,
    isArray: true,
    nullable: true,
    description:
      'What the viewer is emailed about here. Null follows their settings.',
  })
  @IsIn(schema.emailEvents, { each: true })
  @IsOptional()
  emailEvents: (typeof schema.emailEvents)[number][] | null;

  @ApiProperty({
    enum: schema.watchActivities,
    isArray: true,
    nullable: true,
    description: 'Null unless the level is `custom`.',
  })
  @IsIn(schema.watchActivities, { each: true })
  @IsOptional()
  activities: (typeof schema.watchActivities)[number][] | null;

  @ApiProperty({
    type: [String],
    description: 'The labels a `custom` watch is narrowed to. Empty for none.',
  })
  @IsString({ each: true })
  labels: string[];
}
