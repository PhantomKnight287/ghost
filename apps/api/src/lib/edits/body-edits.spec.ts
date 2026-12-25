import { describe, expect, it } from 'vitest';

import { bodyVersions } from './body-edits.js';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const edit = (
  id: string,
  body: string | null,
  editorId: string,
  on: number,
) => ({
  id,
  changes: { body },
  editorId,
  editedAt: at(on),
  deletedAt: null,
  deletedById: null,
  currentBody: 'v3',
});
const original = { authorId: 'ada', createdAt: at(0) };

describe('bodyVersions', () => {
  it('has none for a body never edited', () => {
    expect(bodyVersions([], original)).toEqual([]);
  });

  it('gives each text to whoever wrote it, not to whoever replaced it', () => {
    const versions = bodyVersions(
      [edit('e2', 'v2', 'cy', 2), edit('e1', 'v1', 'bo', 1)],
      original,
    );
    expect(
      versions.map(({ body, editorId, editedAt, revisionId, editId }) => [
        body,
        editorId,
        editedAt,
        revisionId,
        editId,
      ]),
    ).toEqual([
      ['v3', 'cy', at(2), null, 'e2'],
      ['v2', 'bo', at(1), 'e2', 'e1'],
      ['v1', 'ada', at(0), 'e1', null],
    ]);
  });

  it('dates the record of the original at the first edit, as GitHub does', () => {
    const first = bodyVersions([edit('e1', 'v1', 'bo', 1)], original).at(-1);
    expect(first).toMatchObject({ editedAt: at(0), recordedAt: at(1) });
  });

  it('reads a deleted version as deleted and a missing body as empty', () => {
    const [, deleted, first] = bodyVersions(
      [
        {
          ...edit('e2', null, 'bo', 2),
          deletedAt: at(5),
          deletedById: 'ada',
        },
        edit('e1', null, 'bo', 1),
      ],
      original,
    );
    expect(deleted).toMatchObject({
      body: null,
      deletedAt: at(5),
      deletedById: 'ada',
    });
    expect(first).toMatchObject({ body: '', deletedAt: null });
  });
});
