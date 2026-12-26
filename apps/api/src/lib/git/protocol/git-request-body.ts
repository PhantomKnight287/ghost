import { createReadStream } from 'node:fs';
import { PassThrough, pipeline, Readable } from 'node:stream';

/** A request body that can be read more than once and never has to exist in memory all at once. Push bodies routinely exceed the 2 GiB ceiling on a single Buffer operation, so nothing downstream may assume a Buffer. */
export interface GitRequestBody {
  readonly size: number;
  open(start?: number): Readable;
}

export function bufferBody(buffer: Buffer): GitRequestBody {
  return {
    size: buffer.length,
    // an empty body must emit no chunk at all: S3's checksumming stream rejects a zero-length chunk with BadDigest
    open: (start = 0) =>
      Readable.from(start < buffer.length ? [buffer.subarray(start)] : []),
  };
}

export function fileBody(path: string, size: number): GitRequestBody {
  return {
    size,
    open: (start = 0) => createReadStream(path, { start }),
  };
}

/** Emits `header`, then everything `body` holds from `start` onward. Destroying it closes the body, even one it is waiting on. */
export function prefixed(header: Buffer, body: GitRequestBody, start = 0) {
  const output = new PassThrough();
  output.write(header);
  // A body that breaks off reaches the caller as the output's own error.
  return pipeline(body.open(start), output, () => {});
}

export async function readHead(body: GitRequestBody, limit: number) {
  const chunks: Buffer[] = [];
  let length = 0;

  for await (const chunk of body.open(0)) {
    chunks.push(chunk as Buffer);
    length += (chunk as Buffer).length;
    if (length >= limit) break;
  }

  return Buffer.concat(chunks, Math.min(length, limit));
}
