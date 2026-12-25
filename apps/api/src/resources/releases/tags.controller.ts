import {
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Session,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { ErrorResponseDTO } from '../../domain/http.js';
import { TransformToLowercasePipe } from '../../pipes/transform-to-lowercase/transform-to-lowercase.pipe.js';
import { ReleasesService } from './releases.service.js';

@Controller('repositories/:username/:repo/tags')
@ApiTags('Releases')
export class TagsController {
  constructor(private readonly releases: ReleasesService) {}

  @Delete(':tag')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a tag',
    description:
      'Needs write access. A tag containing `/` is sent percent-encoded.',
  })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ type: ErrorResponseDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  @ApiConflictResponse({
    description: 'A release, published or draft, is on the tag.',
    type: ErrorResponseDTO,
  })
  deleteTag(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('tag') tagName: string,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.releases.deleteUnreleasedTag({
      username,
      repo,
      tagName,
      requesterId: session.user.id,
    });
  }
}
