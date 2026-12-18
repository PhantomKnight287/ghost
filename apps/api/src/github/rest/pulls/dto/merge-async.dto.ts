import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';

import { GithubMergePullDTO } from './pull.dto.js';

const MERGE_ACTIONS = ['default', 'direct_merge', 'merge_queue'] as const;

/** The merge GitHub's PUT /pulls/{n}/merge takes, plus where it goes and whether to merge over bypassable rules. */
export class GithubMergeAsyncDTO extends GithubMergePullDTO {
  @ApiPropertyOptional({
    enum: MERGE_ACTIONS,
    default: 'default',
    description: 'Ghost has no merge queue, so `merge_queue` is refused.',
  })
  @IsOptional()
  @IsIn(MERGE_ACTIONS)
  merge_action?: (typeof MERGE_ACTIONS)[number];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  bypass_rules?: boolean;
}

/** Which fields are set follows `status`: a pending merge carries all but `sha`, a merged one `message` and `sha`, a failed one `message`. */
export class GithubMergeAsyncDetailsDTO {
  @ApiProperty()
  message: string;

  @ApiPropertyOptional({ format: 'uuid' })
  uuid?: string;

  @ApiPropertyOptional({ enum: ['merge', 'squash', 'rebase'] })
  merge_method?: string;

  @ApiPropertyOptional({ enum: MERGE_ACTIONS })
  merge_action?: string;

  @ApiPropertyOptional()
  expected_head_sha?: string;

  @ApiPropertyOptional()
  bypass_rules?: boolean;

  @ApiPropertyOptional({ description: 'The merge commit, once merged.' })
  sha?: string;
}

export class GithubMergeAsyncResultDTO {
  @ApiProperty({ enum: ['pending', 'merged', 'failed'] })
  status: string;

  @ApiProperty({ type: GithubMergeAsyncDetailsDTO })
  details: GithubMergeAsyncDetailsDTO;
}
