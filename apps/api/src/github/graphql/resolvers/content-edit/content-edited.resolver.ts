import { Inject, type Type } from '@nestjs/common';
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
import {
  PullRequestNode,
  PullRequestReviewCommentNode,
  PullRequestReviewNode,
} from '../../types/pull-request.type.js';
import { UserContentEditConnection } from '../../types/user-content-edit.type.js';
import {
  ContentEditNodesService,
  type Edited,
} from './content-edit-nodes.service.js';

/** The edit fields for one node type. GitHub's editable types share them, and so share the resolver. */
function contentEditedResolver(node: Type<Edited>) {
  @Resolver(() => node)
  @AllowAnonymous()
  abstract class ContentEditedResolver {
    constructor(
      @Inject(ContentEditNodesService)
      readonly contentEdits: ContentEditNodesService,
    ) {}

    @ResolveField(() => GraphQLISODateTime, { nullable: true })
    async lastEditedAt(
      @Parent() node: Edited,
      @Context() { loaders }: GraphqlContext,
    ) {
      return (await this.contentEdits.lastEdit(node, loaders))?.editedAt;
    }

    @ResolveField(() => Boolean)
    async includesCreatedEdit(
      @Parent() node: Edited,
      @Context() { loaders }: GraphqlContext,
    ) {
      return (await this.contentEdits.lastEdit(node, loaders)) !== null;
    }

    @ResolveField(() => Actor, { nullable: true })
    editor(@Parent() node: Edited, @Context() { loaders }: GraphqlContext) {
      return this.contentEdits.editor(node, loaders);
    }

    @ResolveField(() => UserContentEditConnection, { nullable: true })
    userContentEdits(
      @Parent() node: Edited,
      @Context() { loaders }: GraphqlContext,
      @Args('first', { type: () => Int, nullable: true }) first?: number,
      @Args('last', { type: () => Int, nullable: true }) last?: number,
      @Args('after', { type: () => String, nullable: true }) after?: string,
      @Args('before', { type: () => String, nullable: true }) before?: string,
    ) {
      return this.contentEdits.edits(node, loaders, {
        first,
        last,
        after,
        before,
      });
    }
  }
  return ContentEditedResolver;
}

export class IssueEditsResolver extends contentEditedResolver(IssueNode) {}

export class PullRequestEditsResolver extends contentEditedResolver(
  PullRequestNode,
) {}

export class IssueCommentEditsResolver extends contentEditedResolver(
  IssueCommentNode,
) {}

export class ReviewEditsResolver extends contentEditedResolver(
  PullRequestReviewNode,
) {}

export class ReviewCommentEditsResolver extends contentEditedResolver(
  PullRequestReviewCommentNode,
) {}
