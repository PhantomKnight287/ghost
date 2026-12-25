import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';

import { signLfsToken } from '../../../lib/git/lfs/lfs-token.js';
import {
  AuthenticationRequiredError,
  RepositoryForbiddenError,
} from '../../../lib/repositories/access/repository-access.errors.js';
import { RepositoryNotFoundError } from '../../../lib/repositories/repositories.errors.js';
import { GitBasicAuthMiddleware } from './git-basic-auth.middleware.js';

const basic = (username: string, password: string) =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
const SECRET = 'lfs-secret';
const bearer = (operation: 'download' | 'upload', repositoryId = 'repo_1') =>
  `Bearer ${signLfsToken(SECRET, { userId: 'user_owner', repositoryId, operation, expiresAt: Date.now() + 60_000 })}`;
const LFS_BATCH = '/owner/repo/info/lfs/objects/batch';

function harness({
  verify = { valid: true, key: { id: 'key_1', referenceId: 'user_owner' } },
  authorize = vi
    .fn()
    .mockResolvedValue({ id: 'repo_1', visibility: 'private' }),
  blocked = false,
}: {
  verify?: unknown;
  authorize?: ReturnType<typeof vi.fn>;
  blocked?: boolean;
} = {}) {
  // oauthAppBlocked reads one row, there only while the organization keeps the app out.
  const db = {
    select: () => ({
      from: () => ({ where: async () => (blocked ? [{ blocked: true }] : []) }),
    }),
  };
  const api = { verifyApiKey: vi.fn().mockResolvedValue(verify) };
  const instance = {
    api,
    $context: Promise.resolve({
      internalAdapter: { findUserById: async () => ({ kind: 'user' }) },
    }),
  };
  const auth = { api, instance };
  // Rate limiting has its own e2e suite; here every request has budget left.
  const limiter = {
    consume: vi.fn().mockResolvedValue({
      budget: { name: 'git', resource: 'git', limit: 60 },
      used: 1,
      remaining: 59,
      resetAt: 0,
      retryAfter: 60,
      allowed: true,
    }),
  };
  const middleware = new GitBasicAuthMiddleware(
    auth as never,
    { authorize } as never,
    limiter as never,
    { verify: vi.fn().mockResolvedValue(null) } as never,
    { verify: vi.fn().mockResolvedValue(null) } as never,
    db as never,
    new ConfigService({ BETTER_AUTH_SECRET: SECRET }),
  );

  const res = {
    set: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    type: vi.fn().mockReturnThis(),
    send: vi.fn(),
  };
  const next = vi.fn();

  const run = async (overrides: Record<string, unknown>) => {
    const req = {
      params: { username: 'owner', repo: 'repo' },
      headers: {},
      query: {},
      path: '/owner/repo/info/refs',
      ...overrides,
    };
    await middleware.use(req as never, res as never, next);
    return req as { actor?: unknown; apiKeyId?: unknown };
  };

  return { run, res, next, auth, authorize };
}

describe('GitBasicAuthMiddleware', () => {
  it('lets an authorized request through with the resolved actor', async () => {
    const { run, next } = harness();

    const req = await run({
      headers: { authorization: basic('anything', 'ghost_pat_k') },
    });

    expect(next).toHaveBeenCalledWith();
    expect(req.actor).toEqual({ userId: 'user_owner' });
    expect(req.apiKeyId).toBe('key_1');
  });

  it('passes an anonymous actor through for a public fetch', async () => {
    const { run, next, authorize } = harness();

    await run({});

    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ requesterId: undefined, operation: 'read' }),
    );
    expect(next).toHaveBeenCalledWith();
  });

  it('challenges instead of failing when authorization needs an identity', async () => {
    const { run, res, next } = harness({
      authorize: vi.fn().mockRejectedValue(new AuthenticationRequiredError()),
    });

    await run({});

    expect(res.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Basic realm="Ghost"',
    );
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('says to use a token when the credentials sent are refused', async () => {
    const { run, res } = harness({
      authorize: vi.fn().mockRejectedValue(new AuthenticationRequiredError()),
    });

    await run({
      headers: { authorization: basic('owner', 'login-password') },
    });

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.type).toHaveBeenCalledWith('text/plain');
    expect(res.send).toHaveBeenCalledWith(
      expect.stringContaining('/settings/tokens'),
    );
  });

  it('forwards every other failure to the error filter', async () => {
    const error = new Error('boom');
    const { run, res, next } = harness({
      authorize: vi.fn().mockRejectedValue(error),
    });

    await run({});

    expect(next).toHaveBeenCalledWith(error);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('treats a push and its ref advertisement as a write', async () => {
    for (const req of [
      { path: '/owner/repo/git-receive-pack' },
      { query: { service: 'git-receive-pack' } },
    ]) {
      const { run, authorize } = harness();
      await run(req);
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({ operation: 'write' }),
      );
    }
  });

  it('keeps a colon in the key and ignores the username', async () => {
    const { run, auth } = harness();

    await run({ headers: { authorization: basic('git', 'ghost_pat_a:b') } });

    expect(auth.api.verifyApiKey).toHaveBeenCalledWith({
      body: { key: 'ghost_pat_a:b' },
    });
  });

  it('treats an invalid key as no credentials at all', async () => {
    const { run, authorize } = harness({ verify: { valid: false, key: null } });

    await run({ headers: { authorization: basic('git', 'revoked') } });

    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ requesterId: undefined }),
    );
  });

  it('strips the .git suffix clone URLs carry', async () => {
    const { run, authorize } = harness();

    await run({ params: { username: 'owner', repo: 'repo.git' } });

    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ repo: 'repo' }),
    );
  });

  it('treats an LFS upload, PUT and lock change as a write', async () => {
    for (const req of [
      { path: LFS_BATCH, body: { operation: 'upload' } },
      { path: '/owner/repo/info/lfs/objects/abc', method: 'PUT' },
      { path: '/owner/repo/info/lfs/locks/verify', method: 'POST' },
    ]) {
      const { run, authorize } = harness();
      await run(req);
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({ operation: 'write' }),
      );
    }
  });

  it('accepts a git-lfs-authenticate token on the LFS API of its repository', async () => {
    const { run, next } = harness();

    const req = await run({
      path: LFS_BATCH,
      method: 'POST',
      body: { operation: 'upload' },
      headers: { authorization: bearer('upload') },
    });

    expect(next).toHaveBeenCalledWith();
    expect(req.actor).toEqual({ userId: 'user_owner' });
  });

  it('refuses a token outside its scope', async () => {
    for (const req of [
      {
        path: '/owner/repo/git-receive-pack',
        headers: { authorization: bearer('upload') },
      },
      {
        path: LFS_BATCH,
        headers: { authorization: bearer('download', 'repo_2') },
      },
      {
        path: LFS_BATCH,
        body: { operation: 'upload' },
        headers: { authorization: bearer('download') },
      },
    ]) {
      const { run, res, next } = harness();
      await run(req);
      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('treats a forged or expired token as no credentials at all', async () => {
    const expired = `Bearer ${signLfsToken(SECRET, { userId: 'user_owner', repositoryId: 'repo_1', operation: 'download', expiresAt: Date.now() - 1 })}`;
    const forged = `Bearer ${signLfsToken('other', { userId: 'user_owner', repositoryId: 'repo_1', operation: 'download', expiresAt: Date.now() + 60_000 })}`;
    for (const authorization of [expired, forged]) {
      const { run, authorize } = harness();
      await run({ path: LFS_BATCH, headers: { authorization } });
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({ requesterId: undefined }),
      );
    }
  });
  it('refuses a key without repo on a private repository, and a read-only scope on a push', async () => {
    const publicOnly = harness({
      verify: {
        valid: true,
        key: {
          id: 'key_1',
          referenceId: 'user_owner',
          permissions: { scopes: ['public_repo'] },
        },
      },
    });
    await publicOnly.run({
      headers: { authorization: basic('x', 'ghost_pat_k') },
    });
    expect(publicOnly.next).toHaveBeenCalledWith(
      expect.any(RepositoryNotFoundError),
    );

    const readOrg = harness({
      verify: {
        valid: true,
        key: {
          id: 'key_1',
          referenceId: 'user_owner',
          permissions: { scopes: ['read:org'] },
        },
      },
      authorize: vi
        .fn()
        .mockResolvedValue({ id: 'repo_1', visibility: 'public' }),
    });
    await readOrg.run({
      headers: { authorization: basic('x', 'ghost_pat_k') },
      query: { service: 'git-receive-pack' },
    });
    expect(readOrg.next).toHaveBeenCalledWith(
      expect.any(RepositoryForbiddenError),
    );
  });

  it('lets public_repo push to a public repository, and a Ghost key do anything', async () => {
    const publicOnly = harness({
      verify: {
        valid: true,
        key: {
          id: 'key_1',
          referenceId: 'user_owner',
          permissions: { scopes: ['public_repo'] },
        },
      },
      authorize: vi
        .fn()
        .mockResolvedValue({ id: 'repo_1', visibility: 'public' }),
    });
    await publicOnly.run({
      headers: { authorization: basic('x', 'ghost_pat_k') },
      query: { service: 'git-receive-pack' },
    });
    expect(publicOnly.next).toHaveBeenCalledWith();

    const ghost = harness();
    await ghost.run({
      headers: { authorization: basic('x', 'ghost_pat_k') },
      query: { service: 'git-receive-pack' },
    });
    expect(ghost.next).toHaveBeenCalledWith();
  });

  it('hides an organization repository from an OAuth app the organization keeps out, and lets an approved one through', async () => {
    const appKey = {
      valid: true,
      key: {
        id: 'key_1',
        referenceId: 'user_owner',
        metadata: { oauthClientId: 'app_1' },
      },
    };
    const organizationRepository = vi.fn().mockResolvedValue({
      id: 'repo_1',
      visibility: 'public',
      organizationId: 'org_1',
    });

    const kept = harness({
      verify: appKey,
      authorize: organizationRepository,
      blocked: true,
    });
    await kept.run({ headers: { authorization: basic('x', 'ghost_pat_k') } });
    expect(kept.next).toHaveBeenCalledWith(expect.any(RepositoryNotFoundError));

    const approved = harness({
      verify: appKey,
      authorize: organizationRepository,
    });
    await approved.run({
      headers: { authorization: basic('x', 'ghost_pat_k') },
    });
    expect(approved.next).toHaveBeenCalledWith();
  });
});
