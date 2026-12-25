import { Field, GraphQLISODateTime, ID, ObjectType } from '@nestjs/graphql';

import { Connection } from '../connection.js';
import { Node } from './node.interface.js';

@ObjectType('UserContentEdit', { implements: () => [Node] })
export class UserContentEditNode {
  kind = 'UserContentEdit';
  editorGhostId: string | null;
  /** Set on the text as first written, which its author wrote rather than edited. */
  originalAuthorLogin: string | null;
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

  /** The whole text this edit left, as GitHub answers despite the name. Null once the edit is deleted. */
  @Field(() => String, { nullable: true })
  diff: string | null;
}

export const UserContentEditConnection = Connection(
  UserContentEditNode,
  'UserContentEdit',
);
