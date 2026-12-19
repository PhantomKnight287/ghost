import { Field, ID, Int, ObjectType } from '@nestjs/graphql';

import { Connection } from '../connection.js';
import { Node } from './node.interface.js';

@ObjectType('PullRequestStack', { implements: () => [Node] })
export class PullRequestStackNode {
  kind = 'PullRequestStack';
  ghostId: string;
  repositoryGhostId: string;

  @Field(() => ID)
  id: string;

  @Field(() => Int)
  number: number;

  @Field()
  baseRefName: string;

  @Field(() => Int)
  size: number;
}

@ObjectType('PullRequestStackEntry', { implements: () => [Node] })
export class PullRequestStackEntryNode {
  kind = 'PullRequestStackEntry';
  pullRequestNumber: number;

  @Field(() => ID)
  id: string;

  @Field(() => Int)
  position: number;

  @Field(() => PullRequestStackNode, { nullable: true })
  stack: PullRequestStackNode;
}

export const PullRequestStackEntryConnection = Connection(
  PullRequestStackEntryNode,
  'PullRequestStackEntry',
  { edges: true },
);
