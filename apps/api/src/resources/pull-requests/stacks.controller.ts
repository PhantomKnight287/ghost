import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Res,
  Session,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { SignInOptional } from '../../auth/api-key-auth.guard.js';
import { ErrorResponseDTO } from '../../domain/http.js';
import { TransformToLowercasePipe } from '../../pipes/transform-to-lowercase/transform-to-lowercase.pipe.js';
import { StackDTO, StackPullRequestsRequestDTO } from './dto/stack.dto.js';
import { StackRoutesService } from './stack-routes.service.js';

@Controller('repositories/:username/:repo/stacks')
@ApiTags('Pull request stacks')
export class StacksController {
  constructor(private readonly stacks: StackRoutesService) {}

  @Post()
  @ApiOperation({ summary: 'Stack pull requests, bottom first' })
  @ApiCreatedResponse({ type: StackDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  @ApiConflictResponse({ type: ErrorResponseDTO })
  @ApiUnprocessableEntityResponse({ type: ErrorResponseDTO })
  create(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Body() body: StackPullRequestsRequestDTO,
    @Session() session: UserSession,
  ) {
    return this.stacks.create({
      username,
      repo,
      requesterId: session.user.id,
      numbers: body.numbers,
    });
  }

  @Get(':number')
  @SignInOptional()
  @ApiOperation({ summary: 'A stack and its entries' })
  @ApiOkResponse({ type: StackDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  get(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', ParseIntPipe) number: number,
    @Session() session: UserSession,
  ) {
    return this.stacks.get({
      username,
      repo,
      requesterId: session?.user?.id,
      stackNumber: number,
    });
  }

  @Post(':number/add')
  @HttpCode(200)
  @ApiOperation({ summary: 'Put pull requests on top of a stack' })
  @ApiOkResponse({ type: StackDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  @ApiConflictResponse({ type: ErrorResponseDTO })
  @ApiUnprocessableEntityResponse({ type: ErrorResponseDTO })
  add(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', ParseIntPipe) number: number,
    @Body() body: StackPullRequestsRequestDTO,
    @Session() session: UserSession,
  ) {
    return this.stacks.add({
      username,
      repo,
      requesterId: session.user.id,
      stackNumber: number,
      numbers: body.numbers,
    });
  }

  @Post(':number/unstack')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Remove every entry that is not merged or being merged; the stack is gone when none remain',
  })
  @ApiOkResponse({ type: StackDTO })
  @ApiNoContentResponse({ description: 'The stack is gone.' })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  @ApiConflictResponse({ type: ErrorResponseDTO })
  @ApiUnprocessableEntityResponse({ type: ErrorResponseDTO })
  async unstack(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', ParseIntPipe) number: number,
    @Session() session: UserSession,
    @Res({ passthrough: true }) response: Response,
  ) {
    const left = await this.stacks.unstack({
      username,
      repo,
      requesterId: session.user.id,
      stackNumber: number,
    });
    if (!left) response.status(204);
    return left ?? undefined;
  }
}
