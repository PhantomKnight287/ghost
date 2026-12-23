import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { bodyVersions } from '../../../../lib/edits/body-edits.js';
import type { Loaders } from '../../../../lib/github/loaders.js';
import { encodeNodeId } from '../../../../lib/github/node-id.js';
import { toActorNode } from '../../../../lib/github/nodes.js';
import { githubOrigins } from '../../../../lib/github/origins.js';
import { sliceConnection } from '../../connection.js';
import { UserContentEditNode } from '../../types/user-content-edit.type.js';

/** What a node whose body can be edited has in common. */
export type Edited = {
  ghostId: string;
  authorLogin: string;
  body: string;
  createdAt: Date;
};

/** The edit fields GitHub's `Comment` types share, read from the edits recorded for the node's body. */
@Injectable()
export class ContentEditNodesService {
  constructor(private readonly config: ConfigService) {}

  async lastEdit({ ghostId }: Edited, loaders: Loaders) {
    const [latest] = await loaders.bodyEditsByTargetId.load(ghostId);
    return latest ?? null;
  }

  async editor(node: Edited, loaders: Loaders) {
    const latest = await this.lastEdit(node, loaders);
    return this.actor(latest?.editorId ?? null, loaders);
  }

  /** As GitHub lists them: newest first, each edit's `diff` the whole text it left, ending with the text as first written. */
  async edits(
    node: Edited,
    loaders: Loaders,
    page: Parameters<typeof sliceConnection>[1],
  ) {
    const versions = bodyVersions(
      await loaders.bodyEditsByTargetId.load(node.ghostId),
      { body: node.body, authorId: null, createdAt: node.createdAt },
    );
    return sliceConnection(
      versions.map((version) =>
        Object.assign(new UserContentEditNode(), {
          id: encodeNodeId('UserContentEdit', version.editId ?? node.ghostId),
          editorGhostId: version.editorId,
          originalAuthorLogin: version.editId ? null : node.authorLogin,
          deletedByGhostId: version.deletedById,
          createdAt: version.editedAt,
          editedAt: version.editedAt,
          updatedAt: version.deletedAt ?? version.editedAt,
          deletedAt: version.deletedAt,
          diff: version.body,
        }),
      ),
      page,
    );
  }

  async editEditor(edit: UserContentEditNode, loaders: Loaders) {
    if (edit.originalAuthorLogin === null)
      return this.actor(edit.editorGhostId, loaders);
    const row = await loaders.usersByLogin.load(edit.originalAuthorLogin);
    return row ? toActorNode(row, githubOrigins(this.config)) : null;
  }

  async actor(userId: string | null, loaders: Loaders) {
    const row = userId ? await loaders.usersById.load(userId) : null;
    return row ? toActorNode(row, githubOrigins(this.config)) : null;
  }
}
