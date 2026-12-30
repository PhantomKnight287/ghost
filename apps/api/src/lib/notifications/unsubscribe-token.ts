import { createHmac, timingSafeEqual } from 'node:crypto';

import type { EmailReason } from './email-choice.js';

/** What one click turns off: email about a watched repository, about a thread, or for some of the account's reasons. */
export type UnsubscribeScope =
  | { repositoryId: string }
  | { issueId: string }
  | { reasons: EmailReason[] };

export type UnsubscribeClaims = { userId: string } & UnsubscribeScope;

function signature(secret: string, payload: string) {
  return createHmac('sha256', secret)
    .update(`notification-unsubscribe:${payload}`)
    .digest();
}

/** Never expires: it sits in an email, which may be opened years later, and can only turn email off. */
export function signUnsubscribeToken(
  secret: string,
  claims: UnsubscribeClaims,
) {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${payload}.${signature(secret, payload).toString('base64url')}`;
}

/** The claims of a token this secret signed, or null. */
export function verifyUnsubscribeToken(
  secret: string,
  token: string,
): UnsubscribeClaims | null {
  const [payload, signed] = token.split('.');
  if (!payload || !signed) return null;
  const expected = signature(secret, payload);
  const actual = Buffer.from(signed, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return null;
  return JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8'),
  ) as UnsubscribeClaims;
}
