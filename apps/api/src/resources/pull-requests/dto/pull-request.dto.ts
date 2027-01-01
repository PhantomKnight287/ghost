import { LastEditDTO } from '../../content-edits/dto/content-edit.dto.js';
import { schema } from '@ghost/db';
import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsISO8601,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

import { CommitChecksDTO } from '../../checks/dto/check.dto.js';
import {
  REVIEW_FILTERS,
  type ReviewFilter,
} from '../../../lib/pull-requests/review-verdicts.js';
import { GetIssuesQueryDTO } from '../../issues/dto/issue.dto.js';
import { LabelDTO } from '../../issues/dto/label.dto.js';
import { ReviewerDTO } from './pull-request-review.dto.js';

export class PullRequestSideDTO {
  @ApiProperty({
    example: 'bob',
    type: String,
    nullable: true,
    description: 'Null when the repository was deleted.',
  })
  @IsString()
  @IsOptional()
  username: string | null;

  @ApiProperty({ example: 'ghost', type: String, nullable: true })
  @IsString()
  @IsOptional()
  slug: string | null;

  @ApiProperty({ example: 'main' })
  @IsString()
  ref: string;
}

export class PullRequestStackDTO {
  @ApiProperty({ description: "The stack's own number in the repository." })
  @IsInt()
  number: number;

  @ApiProperty({ description: 'How many requests the stack holds.' })
  @IsInt()
  size: number;

  @ApiProperty({ description: '1 is the request closest to the base.' })
  @IsInt()
  position: number;
}

export class PullRequestDTO {
  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty({
    description: 'Per base repository, and what the URL carries.',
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
    enumName: 'PullRequestState',
    enum: schema.pullRequestState.enumValues,
  })
  @IsIn(schema.pullRequestState.enumValues)
  state: (typeof schema.pullRequestState.enumValues)[number];

  @ApiProperty({
    description:
      'A draft cannot be merged until it is marked ready for review.',
  })
  @IsBoolean()
  draft: boolean;

  @ApiProperty({ type: PullRequestSideDTO })
  @ValidateNested()
  @Type(() => PullRequestSideDTO)
  base: PullRequestSideDTO;

  @ApiProperty({ type: PullRequestSideDTO })
  @ValidateNested()
  @Type(() => PullRequestSideDTO)
  head: PullRequestSideDTO;

  @ApiProperty({ description: 'Head tip as of the last read.' })
  @IsString()
  headSha: string;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  mergeCommitSha: string | null;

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

  @ApiProperty({ type: [LabelDTO] })
  @ValidateNested({ each: true })
  @Type(() => LabelDTO)
  labels: LabelDTO[];

  @ApiProperty()
  @IsInt()
  commentCount: number;

  @ApiProperty({
    type: PullRequestStackDTO,
    nullable: true,
    description: 'The stack this request is in, or null.',
  })
  @ValidateNested()
  @Type(() => PullRequestStackDTO)
  @IsOptional()
  stack: PullRequestStackDTO | null;
}

export class SquashMessageDTO {
  @ApiProperty({ example: 'Add a feature (#12)' })
  @IsString()
  title: string;

  @ApiProperty({ description: "The head's commit messages, oldest first." })
  @IsString()
  message: string;
}

export class PullRequestDetailDTO extends PullRequestDTO {
  @ApiProperty({
    description: 'The issue it is, which its edit history is kept under.',
  })
  @IsString()
  issueId: string;

  @ApiProperty({
    type: () => LastEditDTO,
    nullable: true,
    description:
      'The last edit of the description; null when it was never edited.',
  })
  lastEdit: LastEditDTO | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Commit the two branches diverged from.',
  })
  @IsString()
  @IsOptional()
  mergeBase: string | null;

  @ApiProperty({
    description: 'Commits the head branch adds on top of the base.',
  })
  @IsInt()
  commitCount: number;

  @ApiProperty()
  @IsInt()
  changedFiles: number;

  @ApiProperty()
  @IsInt()
  additions: number;

  @ApiProperty()
  @IsInt()
  deletions: number;

  @ApiProperty({
    description: 'Whether the merge is conflict-free right now. Never cached.',
  })
  @IsBoolean()
  mergeable: boolean;

  @ApiProperty({
    type: [String],
    description:
      'Paths that conflict when the head is merged into the base, right now. Empty when it merges cleanly.',
  })
  @IsString({ each: true })
  conflicts: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Why `refs/pull/<number>/head` and `/merge` stopped following the branches: the size limit that refused the last update. Null while they are current.',
  })
  @IsString()
  @IsOptional()
  pullRefsBlocked: string | null;

  @ApiProperty({
    type: SquashMessageDTO,
    nullable: true,
    description:
      'What a squash merge commits unless the merger rewrites it. Null when there is nothing to merge.',
  })
  @ValidateNested()
  @Type(() => SquashMessageDTO)
  @IsOptional()
  squash: SquashMessageDTO | null;

  @ApiProperty({ type: [ReviewerDTO] })
  @ValidateNested({ each: true })
  @Type(() => ReviewerDTO)
  reviewers: ReviewerDTO[];

  @ApiProperty({
    type: CommitChecksDTO,
    nullable: true,
    description:
      "Statuses and check runs of the head commit, or `null` when it has neither. A fork head's count only when the requester can read the fork.",
  })
  @ValidateNested()
  @Type(() => CommitChecksDTO)
  @IsOptional()
  checks: CommitChecksDTO | null;

  @ApiProperty({
    description:
      'True when the requesting user is the author or can write to the base repository.',
  })
  @IsBoolean()
  viewerCanEdit: boolean;
}

export class GetPullRequestsQueryDTO extends PickType(GetIssuesQueryDTO, [
  'q',
  'author',
  'assignee',
  'labels',
  'label',
  'sort',
  'direction',
  'cursor',
  'limit',
]) {
  @ApiPropertyOptional({
    enumName: 'PullRequestStateFilter',
    enum: [...schema.pullRequestState.enumValues, 'all'],
    default: 'open',
  })
  @IsIn([...schema.pullRequestState.enumValues, 'all'])
  @IsOptional()
  state?: (typeof schema.pullRequestState.enumValues)[number] | 'all';

  @ApiPropertyOptional({
    description:
      "Whether `state=closed` and `state=all` list merged pull requests. Left out, `all` does and `closed` does not; GitHub's `is:closed` does.",
  })
  @Transform(({ value }) =>
    value === undefined ? value : value === true || value === 'true',
  )
  @IsBoolean()
  @IsOptional()
  includeMerged?: boolean;

  @ApiPropertyOptional({
    description:
      'Only pull requests asking this username, or `@me`, for a review, directly or through a team.',
  })
  @IsString()
  @IsOptional()
  reviewRequested?: string;

  @ApiPropertyOptional({
    enumName: 'ReviewFilter',
    enum: REVIEW_FILTERS,
    description:
      "Where the reviewers' latest verdicts leave the pull request. One standing change request outweighs any approval; `none` has no standing verdict.",
  })
  @IsIn(REVIEW_FILTERS)
  @IsOptional()
  review?: ReviewFilter;
}

export class GetReviewRequestsQueryDTO extends PickType(
  GetPullRequestsQueryDTO,
  ['cursor', 'limit'],
) {}

export class GetPullRequestsResponseDTO {
  @ApiProperty({ type: [PullRequestDTO] })
  @ValidateNested({ each: true })
  @Type(() => PullRequestDTO)
  pullRequests: PullRequestDTO[];

  @ApiProperty({ description: 'Matching the state filter, ignoring the page.' })
  @IsInt()
  total: number;

  @ApiProperty({ description: 'Open, matching every filter except `state`.' })
  @IsInt()
  openCount: number;

  @ApiProperty({
    description: 'Closed or merged, matching every filter except `state`.',
  })
  @IsInt()
  closedCount: number;

  @ApiProperty({ description: 'Merged, matching every filter except `state`.' })
  @IsInt()
  mergedCount: number;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  nextCursor: string | null;

  @ApiProperty()
  @IsBoolean()
  hasMore: boolean;
}
