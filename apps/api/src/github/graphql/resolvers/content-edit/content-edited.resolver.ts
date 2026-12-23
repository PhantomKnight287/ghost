import { type Type, Inject } from '@nestjs/common';
import {
  Args,
  Context,
  GraphQLISODateTime,
  Int,
  Parent,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import type { GraphqlContext } from '../../../../lib/github/loaders.js';
import { IssueNode } from '../../types/issue.type.js';
import { IssueCommentNode } from '../../types/issue-comment.type.js';
import { Actor } from '../../types/node.interface.js';
import { PullRequestNode } from '../../types/pull-request.type.js';
import { UserContentEditConnection } from '../../types/user-content-edit.type.js';
import { ContentEditNodesService } from './content-edit-nodes.service.js';

type Edited = { ghostId: string };
type TargetType = Parameters<
  ContentEditNodesService['lastEditedAt']
>[0]['type'];

/** `lastEditedAt`, `editor` and `userContentEdits` for one node type: GitHub's three types that can be edited share the fields, and so share the resolver. */
function contentEditedResolver(node: Type<Edited>, type: TargetType) {
  @Resolver(() => node)
  @AllowAnonymous()
  abstract class ContentEditedResolver {
    constructor(
      @Inject(ContentEditNodesService)
      private readonly contentEdits: ContentEditNodesService,
    ) {}

    @ResolveField(() => GraphQLISODateTime, { nullable: true })
    lastEditedAt(
      @Parent() { ghostId }: Edited,
      @Context() { loaders }: GraphqlContext,
    ) {
      return this.contentEdits.lastEditedAt({ type, id: ghostId }, loaders);
    }

    @ResolveField(() => Actor, { nullable: true })
    editor(
      @Parent() { ghostId }: Edited,
      @Context() { loaders }: GraphqlContext,
    ) {
      return this.contentEdits.editor({ type, id: ghostId }, loaders);
    }

    @ResolveField(() => UserContentEditConnection)
    userContentEdits(
      @Parent() { ghostId }: Edited,
      @Context() { loaders }: GraphqlContext,
      @Args('first', { type: () => Int, nullable: true }) first?: number,
      @Args('last', { type: () => Int, nullable: true }) last?: number,
      @Args('after', { type: () => String, nullable: true }) after?: string,
      @Args('before', { type: () => String, nullable: true }) before?: string,
    ) {
      return this.contentEdits.edits({ type, id: ghostId }, loaders, {
        first,
        last,
        after,
        before,
      });
    }
  }
  return ContentEditedResolver;
}

export class IssueEditsResolver extends contentEditedResolver(
  IssueNode,
  'issue',
) {}

export class PullRequestEditsResolver extends contentEditedResolver(
  PullRequestNode,
  'issue',
) {}

export class IssueCommentEditsResolver extends contentEditedResolver(
  IssueCommentNode,
  'issue_comment',
) {}
