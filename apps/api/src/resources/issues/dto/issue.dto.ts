import { LastEditDTO } from '../../content-edits/dto/content-edit.dto.js';
import { ViaAppDTO } from '../../apps/dto/via-app.dto.js';
import { schema } from '@ghost/db';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsISO8601,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { RuleViolationDTO } from '../../pull-requests/dto/pull-request-changes.dto.js';
import { PullRequestReviewDTO } from '../../pull-requests/dto/pull-request-review.dto.js';
import { LabelDTO } from './label.dto.js';

export class AssigneeDTO {
  @ApiProperty()
  @IsString()
  username: string;

  @ApiProperty({ description: 'Display name.' })
  @IsString()
  name: string;
}

export class IssueDTO {
  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty()
  @IsString()
  repositoryId: string;

  @ApiProperty({
    description: 'Per repository, and what the URL carries.',
  })
  @IsInt()
  number: number;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  body: string | null;

  @ApiProperty({
    enumName: 'IssueState',
    enum: schema.issueState.enumValues,
  })
  @IsIn(schema.issueState.enumValues)
  state: (typeof schema.issueState.enumValues)[number];

  @ApiProperty({
    description:
      'True when this number belongs to a pull request; its page lives under `/pulls`.',
  })
  @IsBoolean()
  isPullRequest: boolean;

  @ApiProperty({ description: 'Kept above the repository’s list.' })
  @IsBoolean()
  pinned: boolean;

  @ApiProperty()
  @IsString()
  authorUsername: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  @IsString()
  @IsOptional()
  authorName: string | null;

  @ApiProperty({
    type: () => ViaAppDTO,
    nullable: true,
    description:
      'The app a user-to-server token acted through, shown as "via".',
  })
  viaApp: ViaAppDTO | null;

  @ApiProperty({
    type: () => LastEditDTO,
    nullable: true,
    description: 'The last edit of the text; null when it was never edited.',
  })
  lastEdit: LastEditDTO | null;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  closedByUsername: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  @IsString()
  @IsOptional()
  closedByName: string | null;

  @ApiProperty({ type: [LabelDTO] })
  @ValidateNested({ each: true })
  @Type(() => LabelDTO)
  labels: LabelDTO[];

  @ApiProperty({ example: ['octocat'] })
  @IsArray()
  assignees: string[];

  @ApiProperty({
    type: [AssigneeDTO],
    description: 'The same people as `assignees`, with their display names.',
  })
  @ValidateNested({ each: true })
  @Type(() => AssigneeDTO)
  assignedUsers: AssigneeDTO[];

  @ApiProperty()
  @IsInt()
  commentCount: number;

  @ApiProperty({ type: String, nullable: true })
  @IsISO8601()
  @IsOptional()
  closedAt: string | null;

  @ApiProperty()
  @IsISO8601()
  createdAt: string;

  @ApiProperty()
  @IsISO8601()
  updatedAt: string;

  @ApiProperty({
    description:
      'True when the requesting user is the author or can write to the repository.',
  })
  @IsBoolean()
  viewerCanEdit: boolean;
}

export class IssueDetailDTO extends IssueDTO {}

export const ISSUE_SORTS = ['created', 'updated', 'comments'] as const;
export type IssueSort = (typeof ISSUE_SORTS)[number];

export class GetIssuesQueryDTO {
  @ApiPropertyOptional({
    enumName: 'IssueStateFilter',
    enum: [...schema.issueState.enumValues, 'all'],
    default: 'open',
  })
  @IsIn([...schema.issueState.enumValues, 'all'])
  @IsOptional()
  state?: (typeof schema.issueState.enumValues)[number] | 'all';

  @ApiPropertyOptional({
    description: 'Full-text search over title and body.',
  })
  @IsString()
  @IsOptional()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ description: 'Filter by author username, or `@me`.' })
  @IsString()
  @IsOptional()
  author?: string;

  @ApiPropertyOptional({
    description:
      'Filter by assignee username, or `@me`. `none` keeps what nobody is assigned to.',
  })
  @IsString()
  @IsOptional()
  assignee?: string;

  @ApiPropertyOptional({
    description:
      'Comma-separated label names. An issue must carry all of them.',
    example: 'bug,help wanted',
  })
  @IsString()
  @IsOptional()
  labels?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'A label the issue must carry, repeated for more. Unlike `labels`, a name may hold a comma.',
    example: ['bug', 'help wanted'],
  })
  // A parameter given once arrives as a string.
  @Transform(({ value }) => (value === undefined ? value : [value].flat()))
  @IsString({ each: true })
  @IsOptional()
  label?: string[];

  @ApiPropertyOptional({ enum: ISSUE_SORTS, default: 'created' })
  @IsIn(ISSUE_SORTS)
  @IsOptional()
  sort?: IssueSort;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsIn(['asc', 'desc'])
  @IsOptional()
  direction?: 'asc' | 'desc';

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number;
}

export class GetIssuesResponseDTO {
  @ApiProperty({ type: [IssueDTO] })
  @ValidateNested({ each: true })
  @Type(() => IssueDTO)
  issues: IssueDTO[];

  @ApiProperty({ description: 'Matching every filter except `state`.' })
  @IsInt()
  total: number;

  @ApiProperty()
  @IsInt()
  openCount: number;

  @ApiProperty()
  @IsInt()
  closedCount: number;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  nextCursor: string | null;

  @ApiProperty()
  @IsBoolean()
  hasMore: boolean;
}

export class IssueEventDetailsDTO {
  @ApiPropertyOptional({ type: [RuleViolationDTO] })
  @ValidateNested({ each: true })
  @Type(() => RuleViolationDTO)
  @IsOptional()
  violations?: RuleViolationDTO[];

  @ApiPropertyOptional({
    description: 'The stack a stack event is about, by its number.',
  })
  @IsInt()
  @IsOptional()
  stackNumber?: number;

  @ApiPropertyOptional({
    description: 'The base a base_ref_changed event moved from.',
  })
  @IsString()
  @IsOptional()
  from?: string;

  @ApiPropertyOptional({
    description: 'The base a base_ref_changed event moved to.',
  })
  @IsString()
  @IsOptional()
  to?: string;

  @ApiPropertyOptional({
    description:
      'The branch a base_ref_deleted event names, or a merged event landed on.',
  })
  @IsString()
  @IsOptional()
  ref?: string;
}

export class IssueTimelineEventDTO {
  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty({
    enumName: 'IssueEventType',
    enum: schema.issueEventType.enumValues,
  })
  @IsIn(schema.issueEventType.enumValues)
  type: (typeof schema.issueEventType.enumValues)[number];

  @ApiProperty()
  @IsString()
  actorUsername: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  @IsString()
  @IsOptional()
  actorName: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Avatar URL.' })
  @IsString()
  @IsOptional()
  actorImage: string | null;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  labelName: string | null;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  assigneeUsername: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Display name.' })
  @IsString()
  @IsOptional()
  assigneeName: string | null;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  oldTitle: string | null;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  newTitle: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The commit that closed the issue, the merge commit of a `merged` event, the commit a `committed` event added, the head a `head_force_pushed` event left, or the commit a `head_ref_deleted` branch pointed at.',
  })
  @IsString()
  @IsOptional()
  commitSha: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The head a `head_force_pushed` event replaced.',
  })
  @IsString()
  @IsOptional()
  beforeSha: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "A `committed` event's commit subject, kept in case a force push leaves the commit unreachable.",
  })
  @IsString()
  @IsOptional()
  commitMessage: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "A `committed` event's commit author, as git recorded the name.",
  })
  @IsString()
  @IsOptional()
  commitAuthorName: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The user a `review_requested` or `review_request_removed` event names.',
  })
  @IsString()
  @IsOptional()
  requestedReviewerUsername: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Display name.' })
  @IsString()
  @IsOptional()
  requestedReviewerName: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The team a `review_requested` or `review_request_removed` event names.',
  })
  @IsString()
  @IsOptional()
  requestedTeamSlug: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'octocat/ghost',
    description: 'Repository of the pull request that closed the issue.',
  })
  @IsString()
  @IsOptional()
  sourceRepository: string | null;

  @ApiProperty({ type: Number, nullable: true })
  @IsInt()
  @IsOptional()
  sourceNumber: number | null;

  @ApiProperty({
    type: IssueEventDetailsDTO,
    nullable: true,
    description: 'What a `rules_bypassed` merge went over.',
  })
  @ValidateNested()
  @Type(() => IssueEventDetailsDTO)
  @IsOptional()
  details: IssueEventDetailsDTO | null;

  @ApiProperty()
  @IsISO8601()
  createdAt: string;
}

export class IssueTimelineCommentDTO {
  @ApiProperty({ enum: ['comment'], example: 'comment' })
  @IsIn(['comment'])
  kind: 'comment';

  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty()
  @IsString()
  body: string;

  @ApiProperty()
  @IsString()
  authorUsername: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  @IsString()
  @IsOptional()
  authorName: string | null;

  @ApiProperty({
    type: () => ViaAppDTO,
    nullable: true,
    description:
      'The app a user-to-server token acted through, shown as "via".',
  })
  viaApp: ViaAppDTO | null;

  @ApiProperty({
    type: () => LastEditDTO,
    nullable: true,
    description: 'The last edit of the text; null when it was never edited.',
  })
  lastEdit: LastEditDTO | null;

  @ApiProperty({ type: String, nullable: true, description: 'Avatar URL.' })
  @IsString()
  @IsOptional()
  authorImage: string | null;

  @ApiProperty()
  @IsISO8601()
  createdAt: string;

  @ApiProperty()
  @IsISO8601()
  updatedAt: string;
}

export class IssueTimelineEventItemDTO {
  @ApiProperty({ enum: ['event'], example: 'event' })
  @IsIn(['event'])
  kind: 'event';

  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty({ type: IssueTimelineEventDTO })
  @ValidateNested()
  @Type(() => IssueTimelineEventDTO)
  event: IssueTimelineEventDTO;

  @ApiProperty()
  @IsISO8601()
  createdAt: string;
}

export class IssueReferenceRepositoryDTO {
  @ApiProperty({ example: 'octocat' })
  @IsString()
  username: string;

  @ApiProperty({ example: 'ghost' })
  @IsString()
  slug: string;
}

export class IssueReferenceSourceDTO {
  @ApiProperty()
  @IsInt()
  number: number;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty({ enum: ['open', 'closed', 'merged'] })
  @IsIn(['open', 'closed', 'merged'])
  state: 'open' | 'closed' | 'merged';

  @ApiProperty()
  @IsBoolean()
  isPullRequest: boolean;
}

export class IssueTimelineReferenceDTO {
  @ApiProperty({ enum: ['reference'], example: 'reference' })
  @IsIn(['reference'])
  kind: 'reference';

  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty({
    enumName: 'IssueReferenceSourceType',
    enum: schema.issueReferenceSource.enumValues,
  })
  @IsIn(schema.issueReferenceSource.enumValues)
  sourceType: (typeof schema.issueReferenceSource.enumValues)[number];

  @ApiProperty()
  @IsString()
  actorUsername: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  @IsString()
  @IsOptional()
  actorName: string | null;

  @ApiProperty({ type: IssueReferenceRepositoryDTO })
  @ValidateNested()
  @Type(() => IssueReferenceRepositoryDTO)
  repository: IssueReferenceRepositoryDTO;

  @ApiProperty({
    type: IssueReferenceSourceDTO,
    nullable: true,
    description:
      'The issue or pull request the mention was written in; null for a commit.',
  })
  @ValidateNested()
  @Type(() => IssueReferenceSourceDTO)
  @IsOptional()
  source: IssueReferenceSourceDTO | null;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  commitSha: string | null;

  @ApiProperty()
  @IsISO8601()
  createdAt: string;
}

@ApiExtraModels(
  IssueTimelineCommentDTO,
  IssueTimelineEventItemDTO,
  IssueTimelineReferenceDTO,
  PullRequestReviewDTO,
)
export class GetIssueTimelineResponseDTO {
  @ApiProperty({
    description:
      'Comments, events and mentions from elsewhere interleaved oldest-first, exactly as rendered.',
    type: 'array',
    items: {
      oneOf: [
        { $ref: getSchemaPath(IssueTimelineCommentDTO) },
        { $ref: getSchemaPath(IssueTimelineEventItemDTO) },
        { $ref: getSchemaPath(IssueTimelineReferenceDTO) },
        { $ref: getSchemaPath(PullRequestReviewDTO) },
      ],
    },
  })
  timeline: Array<
    | IssueTimelineCommentDTO
    | IssueTimelineEventItemDTO
    | IssueTimelineReferenceDTO
    | PullRequestReviewDTO
  >;
}
