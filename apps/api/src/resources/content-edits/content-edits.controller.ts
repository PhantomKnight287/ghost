import { Controller, Delete, Get, Param, Session } from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { SignInOptional } from '../../auth/api-key-auth.guard.js';
import { ErrorResponseDTO } from '../../domain/http.js';
import { TransformToLowercasePipe } from '../../pipes/transform-to-lowercase/transform-to-lowercase.pipe.js';
import { ContentEditsService } from './content-edits.service.js';
import {
  ContentRevisionsParamsDTO,
  GetContentRevisionsResponseDTO,
} from './dto/content-edit.dto.js';

@ApiTags('Edit history')
@Controller('repositories/:username/:repo/revisions')
export class ContentEditsController {
  constructor(private readonly edits: ContentEditsService) {}

  @Get(':targetType/:targetId')
  @SignInOptional()
  @ApiOperation({
    summary:
      "Every version of an issue, pull request, comment or review's text",
  })
  @ApiOkResponse({ type: GetContentRevisionsResponseDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  list(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param() { targetType }: ContentRevisionsParamsDTO,
    @Param('targetId') targetId: string,
    @Session() session: UserSession,
  ) {
    return this.edits.list({
      username,
      repo,
      targetType,
      targetId,
      requesterId: session?.user?.id,
    });
  }

  @Delete(':revisionId')
  @ApiOperation({ summary: "Delete a past version's text" })
  @ApiOkResponse({ schema: { type: 'object' } })
  @ApiForbiddenResponse({ type: ErrorResponseDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  delete(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('revisionId') revisionId: string,
    @Session() session: UserSession,
  ) {
    return this.edits.delete({
      username,
      repo,
      revisionId,
      requesterId: session.user.id,
    });
  }
}
