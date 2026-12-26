export const OID_LENGTH = 20;
export const PACK_SHA_LENGTH = 32;
export const ZERO_OID = Buffer.alloc(OID_LENGTH);

export interface RefTransition {
  ref: string;
  oldOid: Buffer;
  newOid: Buffer;
}

export interface WalLayer {
  ulid: string;
  packSha: Buffer;
  size: number;
}

/** One pack holding every object of layers 1 to `seq`, named in object storage by the SHA-256 of its bytes. */
export interface WalCheckpoint {
  seq: number;
  packSha: Buffer;
}

export interface WalIndex {
  seq: number;
  compactedThroughSeq: number;
  refs: Map<string, Buffer>;
  layers: WalLayer[];
  /** A faster way to open the layers it covers, never the only one: they all stay in `layers`. */
  checkpoint: WalCheckpoint | null;
  /** A tombstone: the repository was deleted, and the index stays behind holding nothing so no push can recreate it. */
  deleted: boolean;
}

export interface WalEntryHeader {
  ulid: string;
  createdAt: number;
  pushedBy: string | null;
  transitions: RefTransition[];
}

export function emptyIndex(): WalIndex {
  return {
    seq: 0,
    compactedThroughSeq: 0,
    refs: new Map(),
    layers: [],
    checkpoint: null,
    deleted: false,
  };
}

export function applyTransitions(
  refs: Map<string, Buffer>,
  transitions: RefTransition[],
): Map<string, Buffer> {
  const next = new Map(refs);
  for (const { ref, newOid } of transitions) {
    if (newOid.equals(ZERO_OID)) next.delete(ref);
    else next.set(ref, newOid);
  }
  return next;
}
