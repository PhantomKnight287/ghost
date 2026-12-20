import { Module } from '@nestjs/common';

import { IssuesModule } from '../../../resources/issues/issues.module.js';
import { GithubSearchService } from '../../graphql/resolvers/search/search.service.js';
import { ReposModule } from '../repos/repos.module.js';
import { CommentsController } from './comments.controller.js';
import { GithubCommentsService } from './comments.service.js';
import { IssuesController } from './issues.controller.js';
import { GithubIssuesService } from './issues.service.js';
import { LabelsController } from './labels.controller.js';
import { GithubLabelsService } from './labels.service.js';
import { SearchIssuesController } from './search.controller.js';
import { TimelineController } from './timeline.controller.js';
import { GithubTimelineService } from './timeline.service.js';
import { GithubSearchIssuesService } from './search.service.js';

@Module({
  imports: [IssuesModule, ReposModule],
  // CommentsController and TimelineController first: their `issues/comments` and `issues/events` routes must match before `issues/:number`.
  controllers: [
    CommentsController,
    TimelineController,
    LabelsController,
    IssuesController,
    SearchIssuesController,
  ],
  providers: [
    GithubIssuesService,
    GithubCommentsService,
    GithubLabelsService,
    GithubSearchService,
    GithubSearchIssuesService,
    GithubTimelineService,
  ],
  exports: [GithubIssuesService, GithubSearchService],
})
export class GithubIssuesModule {}
