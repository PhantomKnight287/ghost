import { ApiProperty, OmitType } from '@nestjs/swagger';

import { type Role, roleHierarchy } from '@ghost/permissions';
import {
  RepositorySearchResultDTO,
  SearchRepositoriesResponseDTO,
} from './search-repositories.dto.js';

export class ViewerRepositoryDTO extends RepositorySearchResultDTO {
  @ApiProperty({ enumName: 'ViewerRole', enum: roleHierarchy })
  viewerRole: Role;
}

export class GetViewerRepositoriesResponseDTO extends OmitType(
  SearchRepositoriesResponseDTO,
  ['repositories', 'languages'],
) {
  @ApiProperty({ type: [ViewerRepositoryDTO] })
  repositories: ViewerRepositoryDTO[];
}
