import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, ValidateNested } from 'class-validator';

import { RepositoryImportDTO } from '../../imports/dto/import.dto.js';
import { RepositoryEntity } from '../entities/repository.entity.js';

/** One repository with what the header of its pages shows, so that a page asks once. */
export class RepositoryDetailsDTO extends RepositoryEntity {
  @ApiProperty()
  @IsInt()
  openIssueCount: number;

  @ApiProperty()
  @IsInt()
  openPullRequestCount: number;

  @ApiProperty({
    type: RepositoryImportDTO,
    nullable: true,
    description:
      'How the GitHub import that created it is going, or null when it was never imported.',
  })
  @ValidateNested()
  @Type(() => RepositoryImportDTO)
  @IsOptional()
  import: RepositoryImportDTO | null;
}
