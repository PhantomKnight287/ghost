// k6 run -e BASE_URL=http://localhost:3001 -e PROFILE=steady test/load/api.js, against an instance with its rate limits raised. PROFILE is steady, spike or soak.
import { check } from 'k6';
import http from 'k6/http';

const BASE = __ENV.BASE_URL || 'http://localhost:3001';
const JSON_HEADERS = {
  'content-type': 'application/json',
  origin: __ENV.WEB_ORIGIN || 'http://localhost:3000',
};

const arrival = (rate, stages) => ({
  executor: 'ramping-arrival-rate',
  startRate: rate,
  timeUnit: '1s',
  preAllocatedVUs: 50,
  maxVUs: 400,
  stages,
});
const PROFILES = {
  steady: arrival(5, [
    { duration: '30s', target: 40 },
    { duration: '2m', target: 40 },
  ]),
  spike: arrival(5, [
    { duration: '20s', target: 5 },
    { duration: '5s', target: 250 },
    { duration: '40s', target: 250 },
    { duration: '5s', target: 5 },
    { duration: '30s', target: 5 },
  ]),
  soak: arrival(15, [
    { duration: '1m', target: 15 },
    { duration: __ENV.DURATION || '59m', target: 15 },
  ]),
};

export const options = {
  scenarios: { api: PROFILES[__ENV.PROFILE || 'steady'] },
  thresholds: {
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.999'],
    'http_req_duration{kind:read}': ['p(95)<500'],
    'http_req_duration{kind:write}': ['p(95)<800'],
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

const post = (path, body, headers = {}, tags = {}) =>
  http.post(`${BASE}${path}`, JSON.stringify(body), {
    headers: { ...JSON_HEADERS, ...headers },
    tags,
  });

/** An account with a repository holding one issue. The repository has no commits unless REPO names one git.mjs pushed. */
export function setup() {
  const username = `load${Date.now().toString(36)}`;
  const credentials = {
    email: `${username}@example.com`,
    password: 'correct horse battery staple',
  };
  post('/api/auth/sign-up/email', { ...credentials, name: 'Load', username });
  const signedIn = post('/api/auth/sign-in/email', credentials);
  const cookie = Object.values(signedIn.cookies)
    .map(([{ name, value }]) => `${name}=${value}`)
    .join('; ');
  const { key } = post(
    '/api/auth/api-key/create',
    { name: 'load' },
    { cookie },
  ).json();
  const created = post(
    '/api/repositories',
    { name: 'load', slug: 'load', visibility: 'public' },
    { cookie },
  );
  const own = `${username}/load`;
  const issue = post(
    `/api/repositories/${own}/issues`,
    { title: 'First', body: 'Load test' },
    { cookie },
  );
  if (created.status !== 201 || issue.status !== 201)
    throw new Error(`setup failed: ${created.body} ${issue.body}`);
  return { cookie, key, own, code: __ENV.REPO };
}

export default function (account) {
  const { cookie, key, own, code } = account;
  const roll = Math.random();
  if (roll < 0.06) return write(account);
  if (code && roll < 0.08) return clone(code);

  const asApp = { authorization: `Bearer ${key}` };
  const reads = [
    [`/api/repositories/${own}/issues`, { cookie }],
    [`/api/repositories/${own}/issues/1/timeline`, { cookie }],
    [`/api/v3/repos/${own}/issues`, asApp],
    ['/api/v3/user', asApp],
    ['/openapi.json', {}],
  ];
  if (code)
    reads.push(
      [`/api/repositories/${code}/contents`, { cookie }],
      [`/api/repositories/${code}/readme`, { cookie }],
      [`/api/repositories/${code}/commits`, { cookie }],
      [`/api/repositories/${code}/blob?path=README.md`, { cookie }],
      [`/api/repositories/${code}/blame?path=README.md`, { cookie }],
      [`/api/repositories/${code}/pulls`, { cookie }],
    );
  if (roll < 0.2) {
    const [owner, name] = own.split('/');
    const answer = post(
      '/api/graphql',
      {
        query: `{ viewer { login } repository(owner: "${owner}", name: "${name}") { issues(first: 20) { nodes { number title author { login } } } } }`,
      },
      asApp,
      { kind: 'read', name: 'graphql' },
    );
    check(answer, {
      'graphql answers without errors': (r) =>
        r.status === 200 && !r.json('errors'),
    });
    return;
  }
  const [path, headers] = reads[Math.floor(Math.random() * reads.length)];
  const answer = http.get(`${BASE}${path}`, {
    headers,
    tags: {
      kind: 'read',
      name: path.replace(own, ':own').replace(code, ':code'),
    },
  });
  check(answer, { 'read is 200': (r) => r.status === 200 });
}

function write({ cookie, own }) {
  const answer = post(
    `/api/repositories/${own}/issues/1/comments`,
    { body: `Comment at ${Date.now()}\n\n${'text '.repeat(100)}` },
    { cookie },
    { kind: 'write', name: 'comment' },
  );
  check(answer, { 'write is 201': (r) => r.status === 201 });
}

/** What `git clone` asks for: the refs, then a pack of the branch. */
function clone(code) {
  const tags = { kind: 'clone', name: 'clone' };
  const refs = http.get(
    `${BASE}/${code}.git/info/refs?service=git-upload-pack`,
    { tags },
  );
  const tip = /([0-9a-f]{40}) refs\/heads\/main/.exec(refs.body)?.[1];
  const line = `want ${tip} ofs-delta\n`;
  const pack = http.post(
    `${BASE}/${code}.git/git-upload-pack`,
    `${(line.length + 4).toString(16).padStart(4, '0')}${line}00000009done\n`,
    {
      headers: { 'content-type': 'application/x-git-upload-pack-request' },
      responseType: 'binary',
      tags,
    },
  );
  check(pack, {
    'clone returns a pack': (r) =>
      r.status < 300 &&
      String.fromCharCode(...new Uint8Array(r.body.slice(0, 12))) ===
        '0008NAK\nPACK',
  });
}
