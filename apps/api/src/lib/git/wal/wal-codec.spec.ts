import { describe, expect, it } from 'vitest';

import {
  decodeEntryHeader,
  decodeIndex,
  encodeEntryHeader,
  encodeIndex,
} from './wal-codec.js';
import { createUlid } from './ulid.js';
import { WalCorruptError } from './wal.errors.js';
import { emptyIndex, type WalIndex } from './wal.types.js';

const oid = (byte: number) => Buffer.alloc(20, byte);
const packSha = (byte: number) => Buffer.alloc(32, byte);
const VERSION_OFFSET = 4;

describe('wal-codec', () => {
  it('round-trips an index', () => {
    const ulid = createUlid();
    const index: WalIndex = {
      seq: 42,
      compactedThroughSeq: 7,
      refs: new Map([
        ['refs/heads/main', oid(0xab)],
        ['refs/tags/v1.0.0', oid(0xcd)],
      ]),
      layers: [{ ulid, packSha: packSha(0x11), size: 4096 }],
      checkpoint: null,
      deleted: false,
    };

    const decoded = decodeIndex(encodeIndex(index));

    expect(decoded.seq).toBe(42);
    expect(decoded.compactedThroughSeq).toBe(7);
    expect(decoded.refs.get('refs/heads/main')).toEqual(oid(0xab));
    expect(decoded.layers).toEqual(index.layers);
    expect(decoded.deleted).toBe(false);
  });

  it('an index without a checkpoint keeps its version 1 bytes', () => {
    const encoded = encodeIndex({
      ...emptyIndex(),
      seq: 1,
      refs: new Map([['refs/heads/main', oid(0xab)]]),
      layers: [
        {
          ulid: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
          packSha: packSha(0x11),
          size: 4096,
        },
      ],
    });

    expect(encoded[VERSION_OFFSET]).toBe(1);
    // Captured from the encoder before version 2 existed: indexes already in object storage hold exactly these bytes.
    expect(encoded.toString('hex')).toBe(
      '4757414c01000000000000000001000000000000000000000001000f726566732f68656164732f6d61696eabababababababababababababababababababab0000000101563e3ab5d3d6764c61efb99302bd5b11111111111111111111111111111111111111111111111111111111111111110000000000001000',
    );
  });

  it('round-trips a checkpoint', () => {
    const index: WalIndex = {
      ...emptyIndex(),
      seq: 14,
      refs: new Map([['refs/heads/main', oid(0xab)]]),
    };
    const checkpoint = { seq: 12, packSha: packSha(0x22) };

    const encoded = encodeIndex({ ...index, checkpoint });

    expect(encoded[VERSION_OFFSET]).toBe(2);
    expect(encoded.length).toBe(encodeIndex(index).length + 40);
    expect(decodeIndex(encoded)).toEqual({ ...index, checkpoint });
  });

  it('refuses a version it does not know', () => {
    const encoded = encodeIndex(emptyIndex());
    encoded[VERSION_OFFSET] = 3;

    expect(() => decodeIndex(encoded)).toThrow(
      new WalCorruptError('unsupported index version 3'),
    );
  });

  it('refuses a version 2 index cut short', () => {
    const encoded = encodeIndex({
      ...emptyIndex(),
      checkpoint: { seq: 12, packSha: packSha(0x22) },
    });

    expect(() => decodeIndex(encoded.subarray(0, -1))).toThrow(RangeError);
  });

  it('round-trips a tombstone', () => {
    const decoded = decodeIndex(
      encodeIndex({ ...emptyIndex(), seq: 3, deleted: true }),
    );

    expect(decoded.deleted).toBe(true);
    expect(decoded.seq).toBe(3);
  });

  it('round-trips an empty index', () => {
    const decoded = decodeIndex(encodeIndex(emptyIndex()));

    expect(decoded.seq).toBe(0);
    expect(decoded.refs.size).toBe(0);
    expect(decoded.layers).toHaveLength(0);
  });

  it('rejects a foreign buffer', () => {
    expect(() => decodeIndex(Buffer.alloc(64))).toThrow(WalCorruptError);
  });

  it('reports where the pack begins so headers can be read with a ranged GET', () => {
    const ulid = createUlid();
    const header = encodeEntryHeader({
      ulid,
      createdAt: 1_700_000_000_000,
      pushedBy: 'phantomknight287',
      transitions: [
        { ref: 'refs/heads/main', oldOid: oid(0), newOid: oid(0x22) },
      ],
    });
    const pack = Buffer.from('PACKDATA');

    const decoded = decodeEntryHeader(Buffer.concat([header, pack]));

    expect(decoded.packOffset).toBe(header.length);
    expect(decoded.header.ulid).toBe(ulid);
    expect(decoded.header.pushedBy).toBe('phantomknight287');
    expect(decoded.header.transitions[0].ref).toBe('refs/heads/main');
  });

  it('stores oids as raw bytes rather than hex', () => {
    const encoded = encodeIndex({
      ...emptyIndex(),
      seq: 1,
      refs: new Map([['refs/heads/main', oid(0xab)]]),
    });

    expect(encoded.includes(Buffer.from('abab', 'utf8'))).toBe(false);
  });
});
