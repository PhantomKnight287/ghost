import { Field, GraphQLISODateTime, ID, ObjectType } from '@nestjs/graphql';

import { Connection } from '../connection.js';
import { Node } from './node.interface.js';

@ObjectType('UserContentEdit', { implements: () => [Node] })
export class UserContentEditNode {
  kind = 'UserContentEdit';
  editorGhostId: string | null;
  deletedByGhostId: string | null;

  @Field(() => ID)
  id: string;

  @Field(() => GraphQLISODateTime)
  createdAt: Date;

  @Field(() => GraphQLISODateTime)
  editedAt: Date;

  @Field(() => GraphQLISODateTime)
  updatedAt: Date;

  @Field(() => GraphQLISODateTime, { nullable: true })
  deletedAt: Date | null;

  /** What the edit replaced, which is all Ghost keeps; GitHub's is a patch. Null once the edit is deleted. */
  @Field(() => String, { nullable: true })
  diff: string | null;
}

export const UserContentEditConnection = Connection(
  UserContentEditNode,
  'UserContentEdit',
);
