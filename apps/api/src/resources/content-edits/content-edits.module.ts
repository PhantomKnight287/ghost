import { Module } from '@nestjs/common';

import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import { ContentEditsController } from './content-edits.controller.js';
import { ContentEditsService } from './content-edits.service.js';

@Module({
  controllers: [ContentEditsController],
  providers: [ContentEditsService, RepositoryAccessService],
})
export class ContentEditsModule {}
