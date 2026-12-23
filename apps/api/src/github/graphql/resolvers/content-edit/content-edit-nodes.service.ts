import type { schema } from '@ghost/db';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Loaders } from '../../../../lib/github/loaders.js';
import { toActorNode } from '../../../../lib/github/nodes.js';
import { encodeNodeId } from '../../../../lib/github/node-id.js';
import { githubOrigins } from '../../../../lib/github/origins.js';
import { sliceConnection } from '../../connection.js';
import { UserContentEditNode } from '../../types/user-content-edit.type.js';

type Target = {
  type: (typeof schema.contentEditTarget.enumValues)[number];
  id: string;
};

type Page = {
  first?: number | null;
  last?: number | null;
  after?: string | null;
  before?: string | null;
};

/** `lastEditedAt`, `editor` and `userContentEdits` of an issue, pull request or comment, read from the edits recorded for it. */
@Injectable()
export class ContentEditNodesService {
  constructor(private readonly config: ConfigService) {}

  async lastEditedAt(target: Target, loaders: Loaders) {
    const [latest] = await loaders.contentEditsByTarget.load(
      `${target.type}:${target.id}`,
    );
    return latest?.editedAt ?? null;
  }

  async editor(target: Target, loaders: Loaders) {
    const [latest] = await loaders.contentEditsByTarget.load(
      `${target.type}:${target.id}`,
    );
    return this.actor(latest?.editorId ?? null, loaders);
  }

  async edits(target: Target, loaders: Loaders, page: Page) {
    const rows = await loaders.contentEditsByTarget.load(
      `${target.type}:${target.id}`,
    );
    return sliceConnection(
      rows.map((row) =>
        Object.assign(new UserContentEditNode(), {
          id: encodeNodeId('UserContentEdit', row.id),
          editorGhostId: row.editorId,
          deletedByGhostId: row.deletedById,
          createdAt: row.editedAt,
          editedAt: row.editedAt,
          updatedAt: row.deletedAt ?? row.editedAt,
          deletedAt: row.deletedAt,
          // The body when the edit changed it, otherwise the title or name.
          diff: row.deletedAt
            ? null
            : String(
                row.changes?.body ??
                  row.changes?.title ??
                  row.changes?.name ??
                  '',
              ),
        }),
      ),
      page,
    );
  }

  async actor(userId: string | null, loaders: Loaders) {
    const row = userId ? await loaders.usersById.load(userId) : null;
    return row ? toActorNode(row, githubOrigins(this.config)) : null;
  }
}
