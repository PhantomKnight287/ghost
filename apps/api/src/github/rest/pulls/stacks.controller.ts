import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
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
  GithubListStacksQueryDTO,
  GithubStackDTO,
  GithubStackMinimalDTO,
  GithubStackPullsDTO,
} from './dto/stack.dto.js';
import { GithubStacksService } from './stacks.service.js';

const NUMBER = new ParseIntPipe({ errorHttpStatusCode: 404 });

@RequireAppPermission('pull_requests')
@Controller('v3/repos/:owner/:repo/stacks')
@ApiTags('GitHub compatibility')
@SignInOptional()
@UseFilters(GithubRestFilter)
@UseInterceptors(GithubRestInterceptor)
@ApiGithubErrors()
export class StacksController {
  constructor(private readonly stacks: GithubStacksService) {}

  @Get()
  @ApiOperation({ summary: "A repository's pull request stacks" })
  @ApiOkResponse({ type: [GithubStackMinimalDTO] })
  list(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Query() query: GithubListStacksQueryDTO,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.stacks.list({ owner, repo, viewer }, query);
  }

  @Post()
  @ApiOperation({ summary: 'Stack pull requests, bottom first' })
  @ApiCreatedResponse({ type: GithubStackDTO })
  create(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Body() body: GithubStackPullsDTO,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.stacks.create({ owner, repo, viewer }, body.pull_requests);
  }

  @Get(':stack_number')
  @ApiOperation({ summary: 'A pull request stack' })
  @ApiOkResponse({ type: GithubStackDTO })
  get(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('stack_number', NUMBER) stackNumber: number,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.stacks.get({ owner, repo, viewer }, stackNumber);
  }

  @Post(':stack_number/add')
  @HttpCode(200)
  @ApiOperation({ summary: 'Add pull requests to the top of a stack' })
  @ApiOkResponse({ type: GithubStackDTO })
  add(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('stack_number', NUMBER) stackNumber: number,
    @Body() body: GithubStackPullsDTO,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.stacks.add(
      { owner, repo, viewer },
      stackNumber,
      body.pull_requests,
    );
  }

  @Post(':stack_number/unstack')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Remove every pull request that is not merged or being merged',
  })
  @ApiOkResponse({ type: GithubStackDTO, description: 'Entries remain.' })
  @ApiNoContentResponse({ description: 'None remain; the stack is gone.' })
  async unstack(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('stack_number', NUMBER) stackNumber: number,
    @Viewer() viewer: GithubViewer | null,
    @Res({ passthrough: true }) response: Response,
  ) {
    const stack = await this.stacks.unstack(
      { owner, repo, viewer },
      stackNumber,
    );
    if (!stack) response.status(204);
    return stack ?? undefined;
  }
}
