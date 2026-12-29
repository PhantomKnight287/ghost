import { Controller, Get, Query, Session } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { SignInOptional } from '../../auth/api-key-auth.guard.js';
import {
  ReferencedThreadsQueryDTO,
  ReferencedThreadsResponseDTO,
} from './dto/reference.dto.js';
import { ReferencesService } from './references.service.js';

@Controller('references')
@ApiTags('Issues')
export class ReferencesController {
  constructor(private readonly references: ReferencesService) {}

  @Get()
  @SignInOptional()
  @ApiOperation({
    summary: 'Look up referenced issues and pull requests',
    description:
      'The current title and state of each issue and pull request asked for, in any repositories. One that does not exist and one you cannot read are both left out.',
  })
  @ApiOkResponse({ type: ReferencedThreadsResponseDTO })
  referencedThreads(
    @Query() { references }: ReferencedThreadsQueryDTO,
    @Session() session: UserSession | undefined,
  ) {
    return this.references.threads({
      references,
      requesterId: session?.user?.id,
    });
  }
}
