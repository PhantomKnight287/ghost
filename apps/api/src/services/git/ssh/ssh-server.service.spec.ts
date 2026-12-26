import { once } from 'node:events';
import { connect, createServer, type AddressInfo } from 'node:net';

import type { ConfigService } from '@nestjs/config';
import ssh2 from 'ssh2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SshServerService } from './ssh-server.service.js';

const HOST = '127.0.0.1';

async function freePort() {
  const server = createServer().listen(0, HOST);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

const refused = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, HOST);
    socket.on('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(true));
  });

describe('SshServerService shutdown', () => {
  let port: number;
  let service: SshServerService;

  beforeEach(async () => {
    port = await freePort();
    const values: Record<string, unknown> = {
      GIT_SSH_HOST_KEY: ssh2.utils.generateKeyPairSync('ed25519').private,
      GIT_SSH_PORT: port,
    };
    const config = {
      get: (name: string, fallback?: unknown) => values[name] ?? fallback,
    } as unknown as ConfigService;
    const unused = {} as never;
    service = new SshServerService(
      config,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
    );
    service.onModuleInit();
    await vi.waitFor(async () => expect(await refused(port)).toBe(false));
  });
  afterEach(() => service.onApplicationShutdown());

  it('stops listening, so nothing keeps the process alive', async () => {
    await service.onApplicationShutdown();

    expect(await refused(port)).toBe(true);
  });

  it('closes a connection that never got as far as speaking SSH', async () => {
    const socket = connect(port, HOST);
    socket.resume();
    await once(socket, 'data');

    const started = performance.now();
    await Promise.all([once(socket, 'close'), service.onApplicationShutdown()]);

    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('closes a client that is connected', async () => {
    const client = new ssh2.Client();
    // Asked for a key once the encrypted connection is up, and never answering keeps it open.
    await new Promise<void>((resolve) =>
      client.connect({
        host: HOST,
        port,
        username: 'git',
        authHandler: () => resolve(),
      }),
    );

    const started = performance.now();
    await Promise.all([once(client, 'close'), service.onApplicationShutdown()]);

    expect(performance.now() - started).toBeLessThan(2000);
  });
});
