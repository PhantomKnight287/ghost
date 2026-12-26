import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { MailerOptions } from '@nestjs-modules/mailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { LazyReactAdapter } from './lazy-react-adapter.js';

describe('LazyReactAdapter', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ghost-mail-'));
    await writeFile(
      join(dir, 'greeting.mjs'),
      'export default ({ name }) => `Boo, ${name}`;',
    );
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  const compile = (
    adapter: LazyReactAdapter,
    template: string,
    context: Record<string, unknown>,
  ) => {
    const mail = { data: { template, context, html: '' } };
    return new Promise<string>((resolve, reject) => {
      adapter.compile(
        mail,
        (error) => (error ? reject(error) : resolve(mail.data.html)),
        { template: { dir } } as MailerOptions,
      );
    });
  };

  it('renders emails sent while it is still loading', async () => {
    const adapter = new LazyReactAdapter();

    const [alice, bob] = await Promise.all([
      compile(adapter, 'greeting', { name: 'Alice' }),
      compile(adapter, 'greeting', { name: 'Bob' }),
    ]);

    expect(alice).toContain('Boo, Alice');
    expect(bob).toContain('Boo, Bob');
  });

  it('reports a template that does not exist', async () => {
    await expect(
      compile(new LazyReactAdapter(), 'no-such-template', {}),
    ).rejects.toThrow(/no-such-template/);
  });
});
