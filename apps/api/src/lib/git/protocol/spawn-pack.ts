import { spawn } from 'node:child_process';
import { PassThrough, pipeline, type Readable } from 'node:stream';

import { subprocessEnv } from '../exec/subprocess-env.js';
import {
  type GitServiceName,
  protocolEnv,
  toGitBinary,
} from './git-service.js';

/** Runs upload-pack or receive-pack in `--stateless-rpc` mode and hands back its stdout, warning with whatever it writes to stderr. Destroying the output before its end stops git. */
export function spawnPack({
  service,
  repoDirectory,
  protocol,
  flags = [],
  input,
  warn,
}: {
  service: GitServiceName;
  repoDirectory: string;
  protocol?: string;
  flags?: string[];
  input?: Readable;
  warn: (message: string) => void;
}): Readable {
  const binary = toGitBinary(service);
  const output = new PassThrough();
  const child = spawn(
    'git',
    [binary, '--stateless-rpc', ...flags, repoDirectory],
    { env: { ...subprocessEnv(), ...protocolEnv(protocol) } },
  );

  // Heard here too, since a reply can fail before its reader has attached, and an error nobody listens for ends the process.
  output.on('error', (error) => warn(`${binary} failed: ${error.message}`));

  if (input) {
    // git may answer without reading all it was sent, which breaks the pipe but not the answer. Only an input that broke off while git still listened cuts it short; the error's code cannot tell the two apart, and differs by platform.
    let cutShort = input.destroyed;
    const brokeOff = () => {
      cutShort ||= !input.readableEnded && !child.stdin.destroyed;
    };
    input.once('error', brokeOff).once('close', brokeOff);
    pipeline(input, child.stdin, (error) => {
      if (error && cutShort) output.destroy(error);
    });
  } else child.stdin.end();
  child.stdout.pipe(output);
  child.stderr.on('data', (chunk: Buffer) =>
    warn(`${binary} stderr: ${chunk.toString()}`),
  );
  child.on('error', (error) => output.destroy(error));
  output.on('close', () => {
    if (!output.readableEnded && child.exitCode === null) child.kill('SIGTERM');
  });

  return output;
}
