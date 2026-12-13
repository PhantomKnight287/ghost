import { Module } from '@nestjs/common';

import { PullRefsModule } from '../../pull-refs/pull-refs.module.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import { IssueReferencesService } from '../../services/issues/issue-references.service.js';
import { UsersService } from '../../services/users/users.service.js';
import { IssuesController } from './issues.controller.js';
import { IssuesService } from './issues.service.js';
import { LabelsController } from './labels.controller.js';
import { SuggestionsController } from './suggestions.controller.js';
import { SuggestionsService } from './suggestions.service.js';

@Module({
  imports: [PullRefsModule],
  controllers: [IssuesController, LabelsController, SuggestionsController],
  providers: [
    IssuesService,
    SuggestionsService,
    IssueReferencesService,
    UsersService,
    RepositoryAccessService,
  ],
  exports: [IssuesService, IssueReferencesService],
})
export class IssuesModule {}
