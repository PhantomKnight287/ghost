import { LastEditDTO } from '../../content-edits/dto/content-edit.dto.js';
import { ViaAppDTO } from '../../apps/dto/via-app.dto.js';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsISO8601,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class IssueCommentDTO {
  @ApiProperty()
  @IsString()
  id: string;

  @ApiProperty({ description: 'Markdown, rendered by the client.' })
  @IsString()
  body: string;

  @ApiProperty()
  @IsString()
  authorUsername: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  authorName: string | null;

  @ApiProperty({
    type: () => ViaAppDTO,
    nullable: true,
    description:
      'The app a user-to-server token acted through, shown as "via".',
  })
  viaApp: ViaAppDTO | null;

  @ApiProperty({
    type: () => LastEditDTO,
    nullable: true,
    description: 'The last edit of the text; null when it was never edited.',
  })
  lastEdit: LastEditDTO | null;

  @ApiProperty()
  @IsISO8601()
  createdAt: string;

  @ApiProperty()
  @IsISO8601()
  updatedAt: string;
}

export class CreateIssueCommentRequestDTO {
  @ApiProperty({ maxLength: 20000 })
  @IsString()
  @IsNotEmpty()
  @Matches(/.*\S.*/, { message: 'Write something first.' })
  @MaxLength(20000)
  body: string;
}

export class UpdateIssueCommentRequestDTO {
  @ApiProperty({ maxLength: 20000 })
  @IsString()
  @IsNotEmpty()
  @Matches(/.*\S.*/, { message: 'Write something first.' })
  @MaxLength(20000)
  body: string;
}

export class GetIssueCommentsResponseDTO {
  @ApiProperty({ type: [IssueCommentDTO] })
  @ValidateNested({ each: true })
  @Type(() => IssueCommentDTO)
  comments: IssueCommentDTO[];
}
