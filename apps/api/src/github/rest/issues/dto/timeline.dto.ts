import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Allow } from 'class-validator';

import { GithubSimpleUserDTO } from '../../users/dto/user.dto.js';

export class GithubTimelinePageQueryDTO {
  @ApiPropertyOptional({ default: 1 })
  @Allow()
  page?: string;

  @ApiPropertyOptional({ default: 30, maximum: 100 })
  @Allow()
  per_page?: string;
}

/** The fields every GitHub issue event carries; each kind adds its own (`label`, `assignee`, `rename`, `requested_reviewer`, …), and timeline items of other kinds take the shape of their resource. */
export class GithubIssueEventDTO {
  @ApiProperty()
  id: number;

  @ApiProperty()
  node_id: string;

  @ApiProperty()
  url: string;

  @ApiProperty({ type: GithubSimpleUserDTO, nullable: true })
  actor: GithubSimpleUserDTO | null;

  @ApiProperty({ example: 'added_to_stack' })
  event: string;

  @ApiProperty({ type: String, nullable: true })
  commit_id: string | null;

  @ApiProperty({ type: String, nullable: true })
  commit_url: string | null;

  @ApiProperty()
  created_at: string;

  @ApiProperty({ type: Object, nullable: true })
  performed_via_github_app: null;
}
