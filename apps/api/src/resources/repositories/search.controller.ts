import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';

import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { SignInOptional } from '../../auth/api-key-auth.guard.js';
import { ErrorResponseDTO } from '../../domain/http.js';
import { ExpensiveRead } from '../../rate-limit/rate-limit.guard.js';
import { GetRepositoriesQueryDTO } from './dto/get-repositories.dto.js';
import {
  SearchCodeQueryDTO,
  SearchCodeResponseDTO,
} from './dto/search-code.dto.js';
import { SearchRepositoriesResponseDTO } from './dto/search-repositories.dto.js';
import { RepositoriesService } from './repositories.service.js';

@Controller('search')
@ApiTags('Search')
export class SearchController {
  constructor(private readonly repositoriesService: RepositoriesService) {}

  @Get('repositories')
  @SignInOptional()
  @ApiOperation({
    summary: 'Search repositories',
    description:
      'Repositories the viewer can see whose name or description matches: public ones, and with a session the private ones they have access to. Pages are cursor-based: pass a response `nextCursor` back as `cursor`.',
  })
  @ApiOkResponse({ type: SearchRepositoriesResponseDTO })
  @ApiBadRequestResponse({ type: ErrorResponseDTO })
  searchRepositories(
    @Query() query: GetRepositoriesQueryDTO,
    @Session() session: UserSession | null,
  ): Promise<SearchRepositoriesResponseDTO> {
    return this.repositoriesService.searchRepositories(query, session?.user.id);
  }

  @Get('code')
  @ExpensiveRead()
  @ApiTooManyRequestsResponse({ type: ErrorResponseDTO })
  @SignInOptional()
  @ApiOperation({
    summary: 'Search code',
    description:
      'Full-text and regex search over the default branch of public repositories, powered by zoekt.',
  })
  @ApiOkResponse({ type: SearchCodeResponseDTO })
  @ApiBadRequestResponse({ type: ErrorResponseDTO })
  @ApiServiceUnavailableResponse({ type: ErrorResponseDTO })
  searchCode(
    @Query() query: SearchCodeQueryDTO,
  ): Promise<SearchCodeResponseDTO> {
    return this.repositoriesService.searchCode({
      query: query.q,
      cursor: query.cursor,
      limit: query.limit,
    });
  }
}
