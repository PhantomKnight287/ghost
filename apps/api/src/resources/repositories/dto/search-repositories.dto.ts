import { schema } from '@ghost/db';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

export class RepositorySearchResultDTO {
  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty({ example: 'octocat' })
  @IsString()
  owner: string;

  @ApiProperty({ example: 'ghost' })
  @IsString()
  name: string;

  @ApiProperty({ example: 'ghost' })
  @IsString()
  slug: string;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  description: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsISO8601()
  lastPushedAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsISO8601()
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsISO8601()
  updatedAt: Date;

  @ApiProperty({
    enumName: 'RepositoryVisibility',
    enum: schema.repositoryVisiblity.enumValues,
  })
  @IsIn(schema.repositoryVisiblity.enumValues)
  visibility: (typeof schema.repositoryVisiblity.enumValues)[number];

  @ApiProperty()
  @IsInt()
  starCount: number;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'TypeScript',
    description:
      'What most of the default branch is written in. Null when it holds no code, or has not been counted yet.',
  })
  @IsString()
  @IsOptional()
  language: string | null;
}

export class SearchRepositoriesResponseDTO {
  @ApiProperty({ type: [RepositorySearchResultDTO] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RepositorySearchResultDTO)
  repositories: RepositorySearchResultDTO[];

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Pass back as `cursor` for the next page. `null` on the last page.',
  })
  @IsString()
  @IsOptional()
  nextCursor: string | null;

  @ApiProperty()
  @IsBoolean()
  hasMore: boolean;

  @ApiProperty({
    type: [String],
    description:
      'The languages `language` can narrow this listing to, by name.',
  })
  @IsString({ each: true })
  languages: string[];
}
