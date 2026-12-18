import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

const REF_PATTERN = /^[^\s~^:?*[\\]+$/;

export class CreatePullRequestRequestDTO {
  @ApiProperty({ example: 'Add a rate limiter' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(20000)
  body?: string;

  @ApiProperty({
    description: 'Branch to merge into, in this repository.',
    example: 'main',
  })
  @IsString()
  @Matches(REF_PATTERN)
  base: string;

  @ApiProperty({
    description:
      'Branch to merge from. `owner:branch` for a fork, or a bare branch name for this repository.',
    example: 'alice:feature',
  })
  @IsString()
  @Matches(/^[^\s~^:?*[\\]+(:[^\s~^:?*[\\]+)?$/)
  head: string;

  @ApiPropertyOptional({ default: false })
  @IsBoolean()
  @IsOptional()
  draft?: boolean;
}

export class UpdatePullRequestRequestDTO {
  @ApiPropertyOptional({ example: 'Add a rate limiter' })
  @IsString()
  @ValidateIf((_, value) => value !== undefined)
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Markdown. `null` clears the description.',
  })
  @IsString()
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @MaxLength(20000)
  body?: string | null;

  @ApiPropertyOptional({
    description:
      'Branch to merge into, in this repository. Refused for a request in a stack, which moves only with its stack.',
    example: 'main',
  })
  @IsString()
  @ValidateIf((_, value) => value !== undefined)
  @Matches(REF_PATTERN)
  base?: string;
}
