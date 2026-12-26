// node test/load/git.mjs <base url> <bare repository> <minutes> [ssh port]: pushes, opens and merges pull requests, and clones over HTTP and SSH beside api.js, checking every result.
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const [base, source, minutes, sshPort] = process.argv.slice(2);
const { hostname } = new URL(base);
const run = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), 'ghost-load-'));
const keyFile = join(dir, 'key');
const username = `git${Date.now().toString(36)}`;
const HANG_MS = 60_000;
let cookie = '';

const git = (...args) =>
  run('git', args, {
    timeout: HANG_MS,
    maxBuffer: 1 << 26,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Load',
      GIT_AUTHOR_EMAIL: `${username}@example.com`,
      GIT_COMMITTER_NAME: 'Load',
      GIT_COMMITTER_EMAIL: `${username}@example.com`,
      GIT_SSH_COMMAND: `ssh -i ${keyFile} -p ${sshPort} -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR`,
    },
  });

async function post(path, body) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
      cookie,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(HANG_MS),
  });
  if (!response.ok)
    throw new Error(`${path} ${response.status} ${await response.text()}`);
  const set = response.headers.getSetCookie();
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  return response.json().catch(() => null);
}

const credentials = {
  email: `${username}@example.com`,
  password: 'correct horse battery staple',
};
await post('/api/auth/sign-up/email', {
  ...credentials,
  name: 'Load',
  username,
});
await post('/api/auth/sign-in/email', credentials);
const { key } = await post('/api/auth/api-key/create', { name: 'load' });
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyFile]);
await post('/api/ssh-keys', {
  title: 'load',
  publicKey: readFileSync(`${keyFile}.pub`, 'utf8').trim(),
});
await post('/api/repositories', {
  name: 'code',
  slug: 'code',
  visibility: 'public',
});

const overHttp = Object.assign(new URL(`/${username}/code.git`, base), {
  username,
  password: key,
}).href;
const overSsh = `ssh://git@${hostname}/${username}/code.git`;
const repository = `/api/repositories/${username}/code`;
await git('-C', source, 'push', '-q', overHttp, 'HEAD:refs/heads/main');
console.log(`REPO=${username}/code`);

const work = join(dir, 'work');
await git('clone', '-q', overHttp, work);
const timings = {};
const failures = [];
const step = async (name, action) => {
  const started = performance.now();
  try {
    const result = await action();
    (timings[name] ??= []).push(performance.now() - started);
    return result;
  } catch (error) {
    failures.push(
      `${name}: ${String(error.stderr || error.message).slice(0, 300)}`,
    );
  }
};

const end = Date.now() + Number(minutes) * 60_000;
for (let round = 1; Date.now() < end; round++) {
  const branch = `change-${round}`;
  const remote = sshPort && round % 2 ? overSsh : overHttp;
  const transport = remote === overSsh ? 'ssh' : 'http';
  await git('-C', work, 'fetch', '-q', overHttp, 'main');
  await git('-C', work, 'checkout', '-q', '-B', branch, 'FETCH_HEAD');
  writeFileSync(
    join(work, `load-${round % 50}.txt`),
    `${round} ${'x'.repeat(20_000)}\n`,
  );
  await git('-C', work, 'add', '-A');
  await git('-C', work, 'commit', '-q', '-m', `Change ${round}`);
  const { stdout } = await git('-C', work, 'rev-parse', 'HEAD');
  await step(`push ${transport}`, () =>
    git('-C', work, 'push', '-q', remote, branch),
  );
  const pull = await step('open pull request', () =>
    post(`${repository}/pulls`, {
      title: `Change ${round}`,
      base: 'main',
      head: branch,
    }),
  );
  if (pull)
    await step('merge', () =>
      post(`${repository}/pulls/${pull.number}/merge`, {}),
    );

  const copy = join(dir, 'copy');
  await step(`clone ${transport}`, async () => {
    await git('clone', '-q', '--bare', remote, copy);
    await git('-C', copy, 'fsck', '--connectivity-only');
    await git('-C', copy, 'merge-base', '--is-ancestor', stdout.trim(), 'main');
  });
  rmSync(copy, { recursive: true, force: true });
  await new Promise((resolve) => setTimeout(resolve, 5000));
}

for (const [name, taken] of Object.entries(timings)) {
  taken.sort((a, b) => a - b);
  const at = (share) =>
    Math.round(taken[Math.floor((taken.length - 1) * share)]);
  console.log(
    `${name}: ${taken.length} ok, median ${at(0.5)} ms, max ${at(1)} ms`,
  );
}
console.log(`failures: ${failures.length}`);
for (const failure of failures.slice(0, 20)) console.log(failure);
rmSync(dir, { recursive: true, force: true });
process.exitCode = failures.length ? 1 : 0;
