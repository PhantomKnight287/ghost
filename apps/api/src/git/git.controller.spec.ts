import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';

import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GitController } from './git.controller.js';
import type { GitService } from './git.service.js';
import type { GitAuthorizedRequest, GitPackRequest } from './types.js';

describe('GitController', () => {
  let close: () => void;
  /** Settles once the server knows its client is gone. */
  let gone: Promise<unknown>;
  afterEach(() => close());

  /** Serves `body` as the answer to `method`. */
  async function serve(
    body: PassThrough,
    method: 'uploadPack' | 'receivePack' = 'uploadPack',
  ) {
    const controller = new GitController({
      [method]: async () => ({ headers: {}, body }),
    } as unknown as GitService);
    const server = express()
      .post('/', (req, res) => {
        gone = once(res, 'close');
        return controller[method](
          req as unknown as GitPackRequest & GitAuthorizedRequest,
          res,
        );
      })
      .listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    close = () => server.close();
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/`;
  }

  it('sends the whole reply', async () => {
    const body = new PassThrough();
    const url = await serve(body);
    body.end('PACK');

    const response = await fetch(url, { method: 'POST' });

    expect(await response.text()).toBe('PACK');
  });

  it('cuts the connection when the reply breaks off, so half of one never reads as whole', async () => {
    const body = new PassThrough();
    const url = await serve(body);
    body.write('PA');

    const response = await fetch(url, { method: 'POST' });
    body.destroy(new Error('the spool is gone'));

    await expect(response.text()).rejects.toThrow();
  });

  it('drops the reply to a fetch whose client went away, which stops git', async () => {
    const body = new PassThrough();
    const url = await serve(body);
    body.write('PA');
    const client = new AbortController();

    await fetch(url, { method: 'POST', signal: client.signal });
    client.abort();

    await vi.waitFor(() => expect(body.destroyed).toBe(true));
  });

  it('reads the reply to a push to its end though its client went away, since the push is already committed', async () => {
    const body = new PassThrough();
    const ended = vi.fn();
    body.on('end', ended);
    const url = await serve(body, 'receivePack');
    body.write('PA');
    const client = new AbortController();

    await fetch(url, { method: 'POST', signal: client.signal });
    client.abort();
    await gone;
    // more than the stream buffers, so it only ends if something reads it
    body.end(Buffer.alloc(1 << 20));

    await vi.waitFor(() => expect(ended).toHaveBeenCalled());
  });

  it('cuts the connection when the reply had already failed', async () => {
    const body = new PassThrough();
    const url = await serve(body);
    body.on('error', () => {}).destroy(new Error('the spool is gone'));

    await expect(
      fetch(url, { method: 'POST', signal: AbortSignal.timeout(2000) }),
    ).rejects.toThrow('fetch failed');
  });
});
