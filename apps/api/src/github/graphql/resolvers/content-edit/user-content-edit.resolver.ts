import { Context, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import type { GraphqlContext } from '../../../../lib/github/loaders.js';
import { Actor } from '../../types/node.interface.js';
import { UserContentEditNode } from '../../types/user-content-edit.type.js';
import { ContentEditNodesService } from './content-edit-nodes.service.js';

@Resolver(() => UserContentEditNode)
@AllowAnonymous()
export class UserContentEditResolver {
  constructor(private readonly edits: ContentEditNodesService) {}

  @ResolveField(() => Actor, { nullable: true })
  editor(
    @Parent() edit: UserContentEditNode,
    @Context() { loaders }: GraphqlContext,
  ) {
    return this.edits.actor(edit.editorGhostId, loaders);
  }

  @ResolveField(() => Actor, { nullable: true })
  deletedBy(
    @Parent() edit: UserContentEditNode,
    @Context() { loaders }: GraphqlContext,
  ) {
    return this.edits.actor(edit.deletedByGhostId, loaders);
  }
}
