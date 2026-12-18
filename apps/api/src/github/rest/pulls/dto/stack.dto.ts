import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsOptional,
  Min,
} from 'class-validator';

import { GithubSimpleUserDTO } from '../../users/dto/user.dto.js';
import { GithubPageQueryDTO } from '../../issues/dto/issue.dto.js';

export class GithubListStacksQueryDTO extends GithubPageQueryDTO {
  @ApiPropertyOptional({
    description: 'Only the stack holding this pull request.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pull_request?: number;
}

export class GithubStackPullsDTO {
  @ApiProperty({
    type: [Number],
    description: 'Pull request numbers, bottom of the stack first.',
  })
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  pull_requests: number[];
}

export class GithubStackRepoDTO {
  @ApiProperty({ type: Number, nullable: true })
  id: number | null;

  @ApiProperty()
  url: string;

  @ApiProperty()
  name: string;
}

export class GithubStackBranchDTO {
  @ApiProperty()
  ref: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null once the branch is gone.',
  })
  sha: string | null;

  @ApiProperty({ type: GithubStackRepoDTO })
  repo: GithubStackRepoDTO;
}

export class GithubStackHeadDTO {
  @ApiProperty()
  ref: string;

  @ApiProperty()
  sha: string;
}

export class GithubStackBaseDTO {
  @ApiProperty()
  ref: string;
}

export class GithubStackEntryDTO {
  @ApiProperty()
  id: number;

  @ApiProperty()
  number: number;

  @ApiProperty()
  url: string;

  @ApiProperty()
  node_id: string;

  @ApiProperty()
  html_url: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: ['open', 'closed'] })
  state: 'open' | 'closed';

  @ApiProperty({ type: String, nullable: true })
  merged_at: string | null;

  @ApiProperty()
  draft: boolean;

  @ApiProperty({ type: GithubSimpleUserDTO, nullable: true })
  user: GithubSimpleUserDTO | null;

  @ApiProperty({ type: GithubStackBranchDTO })
  head: GithubStackBranchDTO;

  @ApiProperty({ type: GithubStackBranchDTO })
  base: GithubStackBranchDTO;
}

export class GithubStackMinimalEntryDTO {
  @ApiProperty()
  number: number;

  @ApiProperty({ enum: ['open', 'closed'] })
  state: 'open' | 'closed';

  @ApiProperty()
  draft: boolean;

  @ApiProperty({ type: String, nullable: true })
  merged_at: string | null;

  @ApiProperty({ type: GithubStackHeadDTO })
  head: GithubStackHeadDTO;
}

class GithubStackFieldsDTO {
  @ApiProperty()
  id: number;

  @ApiProperty()
  number: number;

  @ApiProperty()
  node_id: string;

  @ApiProperty()
  url: string;

  @ApiProperty({ type: GithubStackBaseDTO })
  base: GithubStackBaseDTO;

  @ApiProperty({
    description: 'False once every pull request in it is merged.',
  })
  open: boolean;

  @ApiProperty()
  created_at: string;
}

/** GitHub's "Pull Request Stack". */
export class GithubStackDTO extends GithubStackFieldsDTO {
  @ApiProperty({
    type: [GithubStackEntryDTO],
    description: 'Bottom of the stack first.',
  })
  pull_requests: GithubStackEntryDTO[];
}

/** GitHub's "Pull Request Stack Minimal", what the list answers. */
export class GithubStackMinimalDTO extends GithubStackFieldsDTO {
  @ApiProperty({
    type: [GithubStackMinimalEntryDTO],
    description: 'Bottom of the stack first.',
  })
  pull_requests: GithubStackMinimalEntryDTO[];
}
