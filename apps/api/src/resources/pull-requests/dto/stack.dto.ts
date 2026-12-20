import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

export class StackEntryDTO {
  @ApiProperty({ description: 'The pull request number.' })
  @IsInt()
  number: number;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty({ enum: ['open', 'closed'] })
  @IsIn(['open', 'closed'])
  state: 'open' | 'closed';

  @ApiProperty()
  @IsBoolean()
  merged: boolean;

  @ApiProperty()
  @IsBoolean()
  draft: boolean;

  @ApiProperty({ type: String, nullable: true })
  @IsString()
  @IsOptional()
  authorUsername: string | null;

  @ApiProperty({ example: 'main' })
  @IsString()
  baseRef: string;

  @ApiProperty({ example: 'feature' })
  @IsString()
  headRef: string;

  @ApiProperty({ description: '1 is the request closest to the base.' })
  @IsInt()
  position: number;
}

export class StackDTO {
  @ApiProperty({ description: "The stack's own number in the repository." })
  @IsInt()
  number: number;

  @ApiProperty({ example: 'main' })
  @IsString()
  baseRef: string;

  @ApiProperty({ description: 'True while any entry is not merged.' })
  @IsBoolean()
  open: boolean;

  @ApiProperty({ type: [StackEntryDTO] })
  @ValidateNested({ each: true })
  @Type(() => StackEntryDTO)
  entries: StackEntryDTO[];
}

export class StackPullRequestsRequestDTO {
  @ApiProperty({
    type: [Number],
    description:
      'Pull request numbers, from the bottom of the stack to the top.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  numbers: number[];
}
