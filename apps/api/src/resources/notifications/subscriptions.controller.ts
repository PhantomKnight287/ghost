import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Session,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { ErrorResponseDTO } from '../../domain/http.js';
import {
  IssueSubscriptionDTO,
  RepositoryWatchDTO,
  SetIssueSubscriptionRequestDTO,
  SetRepositoryWatchRequestDTO,
} from './dto/notification.dto.js';
import { NotificationsService } from './notifications.service.js';
import { TransformToLowercasePipe } from '../../pipes/transform-to-lowercase/transform-to-lowercase.pipe.js';

@Controller('repositories/:username/:repo')
@ApiTags('Notifications')
export class SubscriptionsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('subscription')
  @ApiOperation({ summary: 'Read how the viewer watches a repository' })
  @ApiOkResponse({ type: RepositoryWatchDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  getWatch(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Session() session: UserSession,
  ): Promise<RepositoryWatchDTO> {
    return this.notifications.getWatch({
      username,
      repo,
      requesterId: session.user.id,
    });
  }

  @Put('subscription')
  @ApiOperation({ summary: 'Watch, stop watching or ignore a repository' })
  @ApiOkResponse({ type: RepositoryWatchDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  setWatch(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Body() body: SetRepositoryWatchRequestDTO,
    @Session() session: UserSession,
  ): Promise<RepositoryWatchDTO> {
    return this.notifications.setWatch({
      username,
      repo,
      requesterId: session.user.id,
      level: body.level,
      email: body.email,
    });
  }

  @Get('issues/:number/subscription')
  @ApiOperation({
    summary:
      'Read whether the viewer is subscribed to an issue or pull request',
  })
  @ApiOkResponse({ type: IssueSubscriptionDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  getSubscription(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', ParseIntPipe) number: number,
    @Session() session: UserSession,
  ): Promise<IssueSubscriptionDTO> {
    return this.notifications.getSubscription({
      username,
      repo,
      number,
      requesterId: session.user.id,
    });
  }

  @Put('issues/:number/subscription')
  @ApiOperation({
    summary: 'Subscribe to or unsubscribe from an issue or pull request',
    description:
      'Unsubscribing outlasts the automatic subscription that commenting adds. Mentions and assignments still notify.',
  })
  @ApiOkResponse({ type: IssueSubscriptionDTO })
  @ApiNotFoundResponse({ type: ErrorResponseDTO })
  setSubscription(
    @Param('username', TransformToLowercasePipe) username: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', ParseIntPipe) number: number,
    @Body() body: SetIssueSubscriptionRequestDTO,
    @Session() session: UserSession,
  ): Promise<IssueSubscriptionDTO> {
    return this.notifications.setSubscription({
      username,
      repo,
      number,
      requesterId: session.user.id,
      subscribed: body.subscribed,
      email: body.email,
    });
  }
}
