import type { AddressInfo } from 'node:net';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthService } from '@thallesp/nestjs-better-auth';

import type { Auth } from '../src/lib/auth.js';

export const DATABASE_URL = process.env.TEST_DATABASE_URL;
export const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT;
export const REDIS_URL = process.env.TEST_REDIS_URL;

export const s3Credentials = {
  S3_ACCESS_KEY_ID: process.env.TEST_S3_ACCESS_KEY_ID ?? 'ghost',
  S3_SECRET_ACCESS_KEY: process.env.TEST_S3_SECRET_ACCESS_KEY ?? 'ghostsecret',
  S3_BUCKET: process.env.TEST_S3_BUCKET ?? 'ghost-e2e',
};

/** Suites need a throwaway Postgres, an S3 endpoint (RustFS from compose.yaml works) and a Redis, and are skipped without them. */
export const hasBackends = Boolean(DATABASE_URL && S3_ENDPOINT && REDIS_URL);

// Every suite on a worker shares its Redis database and calls from 127.0.0.1, so limits stay out of the way unless a suite lowers them.
const UNLIMITED = '100000';

/** Serves the whole app on `port`, random unless given, against the database and bucket global-setup.ts prepared. `env` overrides the defaults below, such as turning the SSH transport on. `configure` runs before anything else is mounted, so middleware it adds sees every request. */
export async function startApp(
  env: Record<string, string> = {},
  port = 0,
  httpsOptions?: { key: Buffer; cert: Buffer },
  configure?: (app: INestApplication) => void,
) {
  Object.assign(process.env, {
    DATABASE_URL,
    S3_ENDPOINT,
    REDIS_URL,
    ...s3Credentials,
    RATE_LIMIT_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_ANONYMOUS_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_SEARCH_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_SIGN_IN_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_FAILED_SIGN_IN_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_SIGN_UP_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_WEB_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_WEB_ANONYMOUS_PER_MINUTE: UNLIMITED,
    RATE_LIMIT_GIT_PER_MINUTE: UNLIMITED,
    WEB_API_SECRET: '',
    BETTER_AUTH_SECRET: 'e2e-secret-e2e-secret-e2e-secret',
    BETTER_AUTH_URL: 'http://127.0.0.1',
    EMAIL_VERIFICATION_ENABLED: 'false',
    // A local .env may configure real delivery; tests must never send mail.
    EMAIL_PROXY: '',
    MAIL_HOST: '',
    ZOEKT_URL: '',
    GIT_SSH_HOST_KEY: '',
    OTEL_EXPORTER_OTLP_ENDPOINT: '',
    PYROSCOPE_SERVER_ADDRESS: '',
    // Suites that need Ghost to sign pass their own key; a local one must not leak in.
    COMMIT_SIGNING_KEY: '',
    ...env,
  });

  // Imported late so the module reads the environment set above.
  const { AppModule } = await import('../src/app.module.js');
  const { configureApp } = await import('../src/app.setup.js');
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication({
    bodyParser: false,
    httpsOptions,
  });
  configure?.(app);
  configureApp(app);
  await app.listen(port, '127.0.0.1');
  const scheme = httpsOptions ? 'https' : 'http';
  return {
    app,
    origin: `${scheme}://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`,
  };
}

/** A fresh account with a session cookie for the API and an API key for git over HTTP. */
export async function signUp(app: INestApplication, username: string) {
  const auth = app.get<AuthService<Auth>>(AuthService).api;
  const email = `${username}@example.com`;
  const password = 'correct horse battery staple';
  const { user } = await auth.signUpEmail({
    body: { email, password, name: 'E2E', username },
  });
  const { headers } = await auth.signInEmail({
    body: { email, password },
    returnHeaders: true,
  });
  return {
    cookie: headers.get('set-cookie') ?? '',
    key: await apiKey(app, user.id),
    userId: user.id,
  };
}

/** Another API key for the same account, each with its own rate limit. */
export async function apiKey(app: INestApplication, userId: string) {
  const auth = app.get<AuthService<Auth>>(AuthService).api;
  const { key } = await auth.createApiKey({ body: { userId } });
  return key;
}

/** An API key holding only `scopes`, as the device flow mints them. */
export async function scopedKey(
  app: INestApplication,
  userId: string,
  scopes: string[],
) {
  const auth = app.get<AuthService<Auth>>(AuthService).api;
  const { key } = await auth.createApiKey({
    body: { userId, permissions: { scopes } },
  });
  return key;
}
