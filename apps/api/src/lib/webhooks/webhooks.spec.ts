import { describe, expect, it } from 'vitest';

import {
  blockedAddress,
  webhookEventOf,
  webhookUrlProblem,
} from './webhooks.js';

describe('webhook addresses', () => {
  it.each([
    ['93.184.216.34', false, false],
    ['127.0.0.1', true, false],
    ['::1', true, false],
    ['10.1.2.3', true, false],
    ['192.168.1.4', true, false],
    ['100.64.0.1', true, false],
    ['fd00::1', true, false],
    ['::ffff:127.0.0.1', true, false],
    ['169.254.169.254', true, true],
    ['fe80::1', true, true],
    ['0.0.0.0', true, true],
  ])(
    '%s: blocked %s, with private networks allowed %s',
    (address, strict, lan) => {
      expect(blockedAddress(address, false)).toBe(strict);
      expect(blockedAddress(address, true)).toBe(lan);
    },
  );

  it('explain what is wrong with a URL', async () => {
    expect(await webhookUrlProblem('https://93.184.216.34/hook', false)).toBe(
      null,
    );
    expect(await webhookUrlProblem('ftp://example.com', false)).toMatch(
      /https:\/\//,
    );
    expect(await webhookUrlProblem('not a url', false)).toMatch(/full URL/);
    expect(await webhookUrlProblem('http://a:b@93.184.216.34', false)).toMatch(
      /username or password/,
    );
    expect(await webhookUrlProblem('http://127.0.0.1:9000', false)).toMatch(
      /private or reserved/,
    );
    expect(await webhookUrlProblem('http://[::1]:9000', false)).toMatch(
      /private or reserved/,
    );
    expect(await webhookUrlProblem('http://127.0.0.1:9000', true)).toBe(null);
  });
});

describe('webhookEventOf', () => {
  it('maps the four lifecycle events of a pull request', () => {
    expect(webhookEventOf('issue.opened', true)).toBe('pull_request.opened');
    expect(webhookEventOf('issue.edited', true)).toBe('pull_request.edited');
    expect(webhookEventOf('issue.closed', true)).toBe('pull_request.closed');
    expect(webhookEventOf('issue.reopened', true)).toBe(
      'pull_request.reopened',
    );
  });

  it("leaves an issue's events alone", () => {
    expect(webhookEventOf('issue.opened', false)).toBe('issue.opened');
    expect(webhookEventOf('issue.closed', false)).toBe('issue.closed');
  });

  it('leaves issue.labeled and issue.commented alone on a pull request', () => {
    expect(webhookEventOf('issue.labeled', true)).toBe('issue.labeled');
    expect(webhookEventOf('issue.commented', true)).toBe('issue.commented');
    expect(webhookEventOf('pull_request.merged', true)).toBe(
      'pull_request.merged',
    );
  });
});
