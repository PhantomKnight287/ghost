import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

/** What has a readable history: bodies, as on GitHub. */
export const HISTORY_TARGETS = [
  'issue',
  'issue_comment',
  'review',
  'review_comment',
] as const;
export type HistoryTarget = (typeof HISTORY_TARGETS)[number];

/** Who last edited a body and when, which is what the "edited" marker shows. */
export class LastEditDTO {
  @ApiProperty({ format: 'date-time' })
  editedAt: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null once the editor has deleted their account.',
  })
  editorUsername: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  editorName: string | null;
}

export class ContentRevisionsParamsDTO {
  @ApiProperty({ enumName: 'HistoryTarget', enum: HISTORY_TARGETS })
  @IsIn(HISTORY_TARGETS)
  targetType: HistoryTarget;
}

export class ContentRevisionDTO {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'What deletes this version; null for the current text, which cannot be deleted.',
  })
  id: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The whole text as this version left it; null once deleted.',
  })
  body: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Who wrote this version.',
  })
  editorUsername: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Display name; for an app’s bot, the app’s name.',
  })
  editorName: string | null;

  @ApiProperty({ format: 'date-time' })
  editedAt: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deletedAt: string | null;

  @ApiProperty({ type: String, nullable: true })
  deletedByUsername: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'Display name.' })
  deletedByName: string | null;

  @ApiProperty({
    description: 'True for whoever wrote this version and for admins.',
  })
  viewerCanDelete: boolean;
}

export class GetContentRevisionsResponseDTO {
  @ApiProperty({
    type: [ContentRevisionDTO],
    description:
      'Newest first, ending with the original; empty for a body never edited.',
  })
  revisions: ContentRevisionDTO[];
}
