import { schema } from '@ghost/db';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import type { FileViewedState } from '../../../lib/pull-requests/viewed-state.js';
import {
  CommitDTO,
  CommitFileDTO,
} from '../../repositories/dto/get-repository-commits.dto.js';
import {
  REQUIREMENTS,
  type Requirement,
} from '../../../lib/rulesets/rulesets.types.js';

export class GetPullRequestCommitsQueryDTO {
  @ApiPropertyOptional({
    description: 'Sha to resume from, taken from a previous `nextCursor`.',
  })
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

export class GetPullRequestCommitsResponseDTO {
  @ApiProperty({ type: [CommitDTO], description: 'Newest first.' })
  @ValidateNested({ each: true })
  @Type(() => CommitDTO)
  commits: CommitDTO[];

  @ApiProperty()
  @IsInt()
  total: number;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  nextCursor: string | null;
}

export class PullRequestCommitPositionDTO {
  @ApiProperty({
    description:
      "Where the commit falls among the pull request's commits, counting from 1 at the oldest.",
  })
  @IsInt()
  position: number;

  @ApiProperty()
  @IsInt()
  total: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The commit listed just before it, older; null for the oldest.',
  })
  @IsString()
  @IsOptional()
  previousSha: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The commit listed just after it, newer; null for the head.',
  })
  @IsString()
  @IsOptional()
  nextSha: string | null;
}

export class PullRequestChangedFileDTO extends CommitFileDTO {
  @ApiProperty({
    description:
      'Mode and blob id of the file at the merge base and at the head, `<mode>:<blob>..<mode>:<blob>`; a mark made against other blobs reads as dismissed.',
  })
  @IsString()
  blobs: string;

  @ApiProperty({
    enum: ['VIEWED', 'DISMISSED', 'UNVIEWED'],
    description:
      "The signed-in viewer's mark: `DISMISSED` when the file changed since they marked it. Always `UNVIEWED` signed out.",
  })
  @IsIn(['VIEWED', 'DISMISSED', 'UNVIEWED'])
  viewerViewedState: FileViewedState;
}

export class GetPullRequestFilesResponseDTO {
  @ApiProperty({
    description:
      'Commit the diff is taken from, the merge base of the two branches.',
  })
  @IsString()
  from: string;

  @ApiProperty({ description: 'Head tip the diff is taken to.' })
  @IsString()
  to: string;

  @ApiProperty({ type: [PullRequestChangedFileDTO] })
  @ValidateNested({ each: true })
  @Type(() => PullRequestChangedFileDTO)
  files: PullRequestChangedFileDTO[];
}

export class OutdatedThreadsQueryDTO {
  @ApiPropertyOptional({
    description:
      'A commit of the pull request, to place the threads on its own diff instead of the whole request.',
  })
  @IsString()
  @Matches(/^[0-9a-f]{40,64}$/)
  @IsOptional()
  commit?: string;
}

export class ThreadLineDTO {
  @ApiProperty({ description: 'Id of the review thread.' })
  id: string;

  @ApiProperty({
    description: "The line it sits on now, on the thread's side of the diff.",
  })
  line: number;

  @ApiProperty({
    description:
      'Whether its file has changed since it was left, in which case its suggestion no longer applies.',
  })
  fileChanged: boolean;
}

export class OutdatedThreadsResponseDTO {
  @ApiProperty({
    description:
      'The base of the diff the threads were placed on: the merge base as the file list reports it, or the parent of `commit`.',
  })
  from: string;

  @ApiProperty({
    description:
      'The head the threads were placed against; a page listing its files at another head must not use these ids.',
  })
  to: string;

  @ApiProperty({
    type: [String],
    description:
      'Ids of the review threads whose line was changed since, or is no longer part of the pull request diff. A thread whose line only moved stays current.',
  })
  ids: string[];

  @ApiProperty({
    type: [ThreadLineDTO],
    description: 'The threads the diff shows a line for.',
  })
  lines: ThreadLineDTO[];
}

export class MarkFileViewedRequestDTO {
  @ApiProperty({ description: 'Path of the file in the diff.' })
  @IsString()
  @MaxLength(4096)
  path: string;

  @ApiPropertyOptional({
    description:
      'The `blobs` the viewer was shown. Left out, the file as it is now is marked.',
  })
  @IsString()
  @IsOptional()
  @Matches(/^[0-7]{6}:[0-9a-f]{40,64}\.\.[0-7]{6}:[0-9a-f]{40,64}$/)
  blobs?: string;
}

export class UnmarkFileViewedQueryDTO {
  @ApiProperty({ description: 'Path of the file in the diff.' })
  @IsString()
  @MaxLength(4096)
  path: string;
}

export class GetPullRequestPatchQueryDTO {
  @ApiPropertyOptional({ description: 'Limit the patch to one path.' })
  @IsString()
  @IsOptional()
  @MaxLength(4096)
  path?: string;

  @ApiPropertyOptional({
    enum: ['ignore'],
    description:
      'ignore leaves out changes that only touch whitespace, as git diff -w does.',
  })
  @IsIn(['ignore'])
  @IsOptional()
  whitespace?: 'ignore';

  @ApiPropertyOptional({
    description:
      'The merge base the caller listed the files at. Answered with 409 once the pull request has moved on, so a patch never stands for another version of the file list.',
  })
  @IsOptional()
  @Matches(/^[0-9a-f]{40,64}$/)
  from?: string;

  @ApiPropertyOptional({
    description:
      'The head the caller listed the files at, checked as `from` is.',
  })
  @IsOptional()
  @Matches(/^[0-9a-f]{40,64}$/)
  to?: string;
}

export const MERGE_METHODS = ['merge', 'squash', 'rebase'] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

export class MergePullRequestRequestDTO {
  @ApiPropertyOptional({
    description:
      'Subject of the merge or squash commit. A rebase keeps every commit message and ignores it.',
  })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({
    description:
      "Body of the squash commit. Defaults to the head's commit messages; an empty string leaves the body out. Ignored by the other methods.",
  })
  @IsString()
  @IsOptional()
  @MaxLength(65536)
  message?: string;

  @ApiPropertyOptional({
    enumName: 'MergeMethod',
    enum: MERGE_METHODS,
    default: 'merge',
    description:
      '`merge` adds a merge commit, `squash` lands the whole request as one commit, `rebase` replays each of its commits onto the base.',
  })
  @IsIn(MERGE_METHODS)
  @IsOptional()
  method?: MergeMethod;

  @ApiPropertyOptional({
    description:
      'The viewer chose to merge over the ruleset requirements they may bypass. Without it a merge that would bypass any is refused.',
  })
  @IsBoolean()
  @IsOptional()
  bypassRules?: boolean;
}

export class MergeRequirementsQueryDTO {
  @ApiPropertyOptional({
    enumName: 'MergeMethod',
    enum: MERGE_METHODS,
    description: 'Left out, the first method the rulesets allow is judged.',
  })
  @IsIn(MERGE_METHODS)
  @IsOptional()
  method?: MergeMethod;
}

export class RuleViolationDTO {
  @ApiProperty({ example: 'refs/heads/main' })
  @IsString()
  ref: string;

  @ApiProperty()
  @IsString()
  rulesetId: string;

  @ApiProperty()
  @IsString()
  rulesetName: string;

  @ApiProperty({
    enumName: 'RuleType',
    enum: schema.rulesetRuleType.enumValues,
  })
  @IsIn(schema.rulesetRuleType.enumValues)
  rule: (typeof schema.rulesetRuleType.enumValues)[number];

  @ApiPropertyOptional({
    enumName: 'RuleRequirement',
    enum: REQUIREMENTS,
    description: 'Which part of a `pull_request` rule is unmet.',
  })
  @IsIn(REQUIREMENTS)
  @IsOptional()
  requirement?: Requirement;

  @ApiProperty()
  @IsString()
  message: string;
}

export const STACK_BLOCKERS = ['draft', 'closed', 'not_rebased'] as const;

export class MergeRequirementsIncludedDTO {
  @ApiProperty({ description: 'The pull request number.' })
  @IsInt()
  number: number;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty({ description: 'The request being merged, last in the group.' })
  @IsBoolean()
  target: boolean;

  @ApiProperty({
    enumName: 'StackMergeBlocker',
    enum: STACK_BLOCKERS,
    isArray: true,
    description: 'Why the merge would refuse this entry.',
  })
  @IsIn(STACK_BLOCKERS, { each: true })
  blockers: (typeof STACK_BLOCKERS)[number][];
}

export class MergeRequirementsAboveDTO {
  @ApiProperty({ description: 'The pull request number.' })
  @IsInt()
  number: number;

  @ApiProperty()
  @IsString()
  title: string;
}

export class MergeRequirementsStackDTO {
  @ApiProperty({ description: "The stack's own number." })
  @IsInt()
  stackNumber: number;

  @ApiProperty({
    example: 'main',
    description: "The branch the stack lands on: the stack's base.",
  })
  @IsString()
  baseRef: string;

  @ApiProperty({
    type: [MergeRequirementsAboveDTO],
    description:
      'The unmerged requests above this one, bottom first. They stay open when it merges, and the next is retargeted to the base.',
  })
  @ValidateNested({ each: true })
  @Type(() => MergeRequirementsAboveDTO)
  above: MergeRequirementsAboveDTO[];

  @ApiProperty({
    type: [MergeRequirementsIncludedDTO],
    description:
      'The unmerged entries a merge takes in, bottom first, the request being merged last.',
  })
  @ValidateNested({ each: true })
  @Type(() => MergeRequirementsIncludedDTO)
  includes: MergeRequirementsIncludedDTO[];

  @ApiProperty({
    type: [RuleViolationDTO],
    description:
      'Unmet requirements of the group as a whole, which the viewer cannot bypass. Empty while an entry has a blocker, since the group is then not judged.',
  })
  @ValidateNested({ each: true })
  @Type(() => RuleViolationDTO)
  groupViolations: RuleViolationDTO[];

  @ApiProperty({
    type: [RuleViolationDTO],
    description: 'Unmet requirements of the group the viewer may bypass.',
  })
  @ValidateNested({ each: true })
  @Type(() => RuleViolationDTO)
  groupBypassed: RuleViolationDTO[];
}

export class MergeRequirementsDTO {
  @ApiProperty({
    type: MergeRequirementsStackDTO,
    nullable: true,
    description:
      'The stack group a merge takes in, or null for a request in no stack.',
  })
  @ValidateNested()
  @Type(() => MergeRequirementsStackDTO)
  @IsOptional()
  stack: MergeRequirementsStackDTO | null;

  @ApiProperty({
    type: [RuleViolationDTO],
    description:
      'Unmet requirements the viewer cannot bypass; any one blocks the merge.',
  })
  @ValidateNested({ each: true })
  @Type(() => RuleViolationDTO)
  violations: RuleViolationDTO[];

  @ApiProperty({
    type: [RuleViolationDTO],
    description:
      'Unmet requirements the viewer may bypass by merging with `bypassRules`.',
  })
  @ValidateNested({ each: true })
  @Type(() => RuleViolationDTO)
  bypassed: RuleViolationDTO[];

  @ApiProperty({
    enumName: 'MergeMethod',
    enum: MERGE_METHODS,
    isArray: true,
    description: 'The merge methods every applicable ruleset allows.',
  })
  @IsIn(MERGE_METHODS, { each: true })
  allowedMethods: MergeMethod[];

  @ApiProperty({
    description: 'A rule on the base asks for approvals or code owner reviews.',
  })
  @IsBoolean()
  reviewsRequired: boolean;

  @ApiProperty({
    type: [String],
    description:
      'Status check contexts the active rulesets require on the base branch, sorted.',
  })
  @IsString({ each: true })
  requiredContexts: string[];
}

export class MergePullRequestResponseDTO {
  @ApiProperty({
    description:
      'The new base tip: the merge commit, the squashed commit, or the last rebased one.',
  })
  @IsString()
  mergeCommitSha: string;

  @ApiProperty({ description: 'Sequence the merge landed at in the base log.' })
  @IsInt()
  seq: number;
}
