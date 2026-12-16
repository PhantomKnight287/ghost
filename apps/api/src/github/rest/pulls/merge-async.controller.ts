import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Put,
  Res,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';

import { SignInOptional } from '../../../auth/api-key-auth.guard.js';
import { RequireAppPermission } from '../../../lib/apps/app-permission.js';
import { TransformToLowercasePipe } from '../../../pipes/transform-to-lowercase/transform-to-lowercase.pipe.js';
import type { GithubViewer } from '../../auth/github-request.js';
import { Viewer } from '../../auth/viewer.decorator.js';
import { ApiGithubErrors } from '../dto/error.dto.js';
import { GithubRestFilter } from '../github-rest.filter.js';
import { GithubRestInterceptor } from '../github-rest.interceptor.js';
import {
  GithubMergeAsyncDTO,
  GithubMergeAsyncResultDTO,
} from './dto/merge-async.dto.js';
import { GithubPullsService } from './pulls.service.js';

const NUMBER = new ParseIntPipe({ errorHttpStatusCode: 404 });
const UUID = new ParseUUIDPipe({ errorHttpStatusCode: 404 });

// Merging moves the base branch, which GitHub reserves for contents:write.
@RequireAppPermission({ pull_requests: 'write', contents: 'write' })
@Controller('v3/repos/:owner/:repo/pulls/:number/merge-async')
@ApiTags('GitHub compatibility')
@SignInOptional()
@UseFilters(GithubRestFilter)
@UseInterceptors(GithubRestInterceptor)
@ApiGithubErrors()
export class MergeAsyncController {
  constructor(private readonly pulls: GithubPullsService) {}

  @Put()
  @ApiOperation({
    summary:
      'Merge a pull request and every stack entry below it in the background',
  })
  @ApiAcceptedResponse({
    type: GithubMergeAsyncResultDTO,
    description: 'Accepted; poll the uuid.',
  })
  @ApiOkResponse({
    type: GithubMergeAsyncResultDTO,
    description: 'Already merged.',
  })
  async submit(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', NUMBER) number: number,
    @Body() body: GithubMergeAsyncDTO,
    @Viewer() viewer: GithubViewer | null,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { accepted, result } = await this.pulls.mergeAsync(
      { owner, repo, viewer },
      number,
      body,
    );
    if (accepted) response.status(202);
    return result;
  }

  @Get(':uuid')
  @ApiOperation({ summary: 'Where a background merge stands' })
  @ApiOkResponse({ type: GithubMergeAsyncResultDTO })
  read(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', NUMBER) number: number,
    @Param('uuid', UUID) uuid: string,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.pulls.mergeAsyncResult({ owner, repo, viewer }, number, uuid);
  }
}
