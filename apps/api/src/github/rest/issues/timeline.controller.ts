import {
  Controller,
  Get,
  Param,
  Query,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { SignInOptional } from '../../../auth/api-key-auth.guard.js';
import {
  PullRequestsOnPulls,
  RequireAppPermission,
} from '../../../lib/apps/app-permission.js';
import { TransformToLowercasePipe } from '../../../pipes/transform-to-lowercase/transform-to-lowercase.pipe.js';
import type { GithubViewer } from '../../auth/github-request.js';
import { Viewer } from '../../auth/viewer.decorator.js';
import { ApiGithubErrors } from '../dto/error.dto.js';
import { GithubRestFilter } from '../github-rest.filter.js';
import { GithubRestInterceptor } from '../github-rest.interceptor.js';
import {
  GithubIssueEventDTO,
  GithubTimelinePageQueryDTO,
} from './dto/timeline.dto.js';
import { GithubTimelineService } from './timeline.service.js';
import { NUMBER, NUMERIC_ID } from '../../../pipes/parse-id/parse-id.pipe.js';

/** Registered before IssuesController, so `issues/events` is not read as issue number "events". */
@RequireAppPermission('issues')
@PullRequestsOnPulls()
@Controller('v3/repos/:owner/:repo/issues')
@ApiTags('GitHub compatibility')
@SignInOptional()
@UseFilters(GithubRestFilter)
@UseInterceptors(GithubRestInterceptor)
@ApiGithubErrors()
export class TimelineController {
  constructor(private readonly timeline: GithubTimelineService) {}

  @Get('events')
  @ApiOperation({ summary: "A repository's issue events, newest first" })
  @ApiOkResponse({ type: [GithubIssueEventDTO] })
  repositoryEvents(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Query() query: GithubTimelinePageQueryDTO,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.timeline.repositoryEvents({ owner, repo, viewer }, query);
  }

  @Get('events/:event_id')
  @ApiOperation({ summary: 'One issue event, with its issue' })
  @ApiOkResponse({ type: GithubIssueEventDTO })
  event(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('event_id', NUMERIC_ID) id: number,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.timeline.event({ owner, repo, viewer }, id);
  }

  @Get(':number/timeline')
  @ApiOperation({
    summary: "An issue's or pull request's timeline, oldest first",
  })
  @ApiOkResponse({ type: [GithubIssueEventDTO] })
  timelineOf(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', NUMBER) number: number,
    @Query() query: GithubTimelinePageQueryDTO,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.timeline.timeline({ owner, repo, viewer }, number, query);
  }

  @Get(':number/events')
  @ApiOperation({
    summary: "An issue's or pull request's events, oldest first",
  })
  @ApiOkResponse({ type: [GithubIssueEventDTO] })
  events(
    @Param('owner', TransformToLowercasePipe) owner: string,
    @Param('repo', TransformToLowercasePipe) repo: string,
    @Param('number', NUMBER) number: number,
    @Query() query: GithubTimelinePageQueryDTO,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.timeline.events({ owner, repo, viewer }, number, query);
  }
}
