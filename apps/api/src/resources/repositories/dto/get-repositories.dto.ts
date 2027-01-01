import { schema } from '@ghost/db';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const REPOSITORY_TYPES = ['source', 'fork'] as const;
const REPOSITORY_SORTS = ['updated', 'name', 'stars'] as const;

export class GetRepositoriesQueryDTO {
  @ApiPropertyOptional({
    description:
      "Keep repositories whose name or description contains this text, ignoring case. `org:<name>` or `user:<name>` keeps one owner's repositories, where the listing spans several owners, and `repo:<owner>/<name>` a single one.",
    example: 'ghost',
  })
  @IsString()
  @IsOptional()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    enum: REPOSITORY_TYPES,
    description:
      'Only repositories that are not forks, or only forks. Omit for both.',
  })
  @IsIn(REPOSITORY_TYPES)
  @IsOptional()
  type?: (typeof REPOSITORY_TYPES)[number];

  @ApiPropertyOptional({
    enumName: 'RepositoryVisibility',
    enum: schema.repositoryVisiblity.enumValues,
    description:
      'Only public or only private repositories. Omit for every one the viewer can see.',
  })
  @IsIn(schema.repositoryVisiblity.enumValues)
  @IsOptional()
  visibility?: (typeof schema.repositoryVisiblity.enumValues)[number];

  @ApiPropertyOptional({
    description:
      'Keep repositories written mostly in this language, ignoring case.',
    example: 'TypeScript',
  })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  language?: string;

  @ApiPropertyOptional({
    enum: REPOSITORY_SORTS,
    default: 'updated',
    description:
      '`updated` is the last push. A `cursor` only continues the sort it came from.',
  })
  @IsIn(REPOSITORY_SORTS)
  @IsOptional()
  sort?: (typeof REPOSITORY_SORTS)[number];

  @ApiPropertyOptional({
    enum: ['asc', 'desc'],
    description: '`asc` by default when sorting by name, `desc` otherwise.',
  })
  @IsIn(['asc', 'desc'])
  @IsOptional()
  direction?: 'asc' | 'desc';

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
    default: 20,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number;
}
