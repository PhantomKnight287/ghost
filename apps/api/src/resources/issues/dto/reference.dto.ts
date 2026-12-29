import { schema } from '@ghost/db';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class ReferencedThreadsQueryDTO {
  @ApiProperty({
    type: String,
    description: 'Up to 50 of `owner/repo#number`, separated by commas.',
    example: 'ghost/ghost#12,ghost/docs#3',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',') : value,
  )
  @IsArray()
  @ArrayMaxSize(50)
  @MaxLength(200, { each: true })
  @Matches(/^[\w.-]+\/[\w.-]+#\d{1,10}$/, { each: true })
  references: string[];
}

export class ReferencedThreadDTO {
  @ApiProperty({ description: 'The reference as it was asked for.' })
  @IsString()
  reference: string;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty({
    enumName: 'PullRequestState',
    enum: schema.pullRequestState.enumValues,
    description: 'Only a pull request can be `merged`.',
  })
  @IsIn(schema.pullRequestState.enumValues)
  state: (typeof schema.pullRequestState.enumValues)[number];

  @ApiProperty()
  @IsBoolean()
  isDraft: boolean;

  @ApiProperty()
  @IsBoolean()
  isPullRequest: boolean;
}

export class ReferencedThreadsResponseDTO {
  @ApiProperty({ type: [ReferencedThreadDTO] })
  @ValidateNested({ each: true })
  @Type(() => ReferencedThreadDTO)
  threads: ReferencedThreadDTO[];
}
