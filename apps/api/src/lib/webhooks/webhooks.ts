import { createCipheriv, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

import type { schema } from '@ghost/db';
import {
  type InstallationEvent,
  type OwningAppEvent,
  type WebhookEvent,
  webhookEvents as events,
} from '@ghost/webhooks';

import type { FieldChange } from '../edits/record-edit.js';
import type { EventType } from '../events/events.js';
import type { Commit } from '../git/commits/list-commits.js';

/** Internally a pull request opens, edits, closes and reopens as an issue; webhooks name those events after the pull request. */
const pullRequestEvents = {
  'issue.opened': 'pull_request.opened',
  'issue.edited': 'pull_request.edited',
  'issue.closed': 'pull_request.closed',
  'issue.reopened': 'pull_request.reopened',
} as const satisfies Partial<Record<EventType, WebhookEvent>>;

/** Events an endpoint can subscribe to: each is published under its own name, or is a pull request's name for an issue event. `ping` is sent on create and on demand, whatever the endpoint chose. */
export const webhookEvents = events satisfies readonly (
  | EventType
  | (typeof pullRequestEvents)[keyof typeof pullRequestEvents]
)[];

export type { WebhookEvent };

/** The name webhooks get `type` under. */
export function webhookEventOf(type: EventType, isPullRequest: boolean) {
  return isPullRequest && Object.hasOwn(pullRequestEvents, type)
    ? pullRequestEvents[type as keyof typeof pullRequestEvents]
    : type;
}

/** A new signing secret, shown to the user once. */
export function newWebhookSecret() {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}

/** Encrypted, not hashed: apps/delivery needs the secret to sign. The format, `v1:` + base64(nonce || ciphertext || tag), is what Go's `gcm.Open` reads. */
export function sealWebhookSecret(key: Buffer, secret: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const sealed = Buffer.concat([
    nonce,
    cipher.update(secret, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `v1:${sealed.toString('base64')}`;
}

/** The key from `WEBHOOK_SECRET_KEY`: 32 bytes, base64-encoded. */
export function webhookSecretKey(value: string | undefined) {
  const key = value ? Buffer.from(value, 'base64') : undefined;
  return key?.length === 32 ? key : undefined;
}

// Mirrors apps/delivery/ssrf.go. Delivery checks the address it actually dials on every send; this check only gives a clear error when the endpoint is saved.
const alwaysBlocked = new BlockList();
alwaysBlocked.addSubnet('0.0.0.0', 8, 'ipv4');
alwaysBlocked.addSubnet('169.254.0.0', 16, 'ipv4');
alwaysBlocked.addSubnet('224.0.0.0', 4, 'ipv4');
alwaysBlocked.addSubnet('fe80::', 10, 'ipv6');
alwaysBlocked.addSubnet('ff00::', 8, 'ipv6');
alwaysBlocked.addAddress('::', 'ipv6');

const privateNetworks = new BlockList();
privateNetworks.addSubnet('10.0.0.0', 8, 'ipv4');
privateNetworks.addSubnet('172.16.0.0', 12, 'ipv4');
privateNetworks.addSubnet('192.168.0.0', 16, 'ipv4');
privateNetworks.addSubnet('127.0.0.0', 8, 'ipv4');
privateNetworks.addSubnet('100.64.0.0', 10, 'ipv4');
privateNetworks.addSubnet('fc00::', 7, 'ipv6');
privateNetworks.addAddress('::1', 'ipv6');

export function blockedAddress(address: string, allowPrivate: boolean) {
  // ::ffff:10.0.0.1 is 10.0.0.1
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  const family = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
  if (alwaysBlocked.check(ip, family)) return true;
  return !allowPrivate && privateNetworks.check(ip, family);
}

/** Why `url` cannot be a webhook endpoint, or null when it can. */
export async function webhookUrlProblem(
  url: string,
  allowPrivate: boolean,
): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Enter a full URL, such as https://example.com/webhook.';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'The URL must start with https:// or http://.';
  }
  if (parsed.username || parsed.password) {
    return 'The URL cannot contain a username or password.';
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  try {
    addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true })).map((entry) => entry.address);
  } catch {
    return `${host} does not resolve.`;
  }
  if (addresses.some((address) => blockedAddress(address, allowPrivate))) {
    return `${host} points to a private or reserved address, which webhooks cannot reach.`;
  }
  return null;
}

/** Whose webhooks these are, once the requester was checked as its admin. `name` is how URLs spell it: `owner/repo` or the organization's slug. */
export type WebhookOwner =
  | { repositoryId: string; name: string }
  | { organizationId: string; name: string }
  | { appId: string; name: string };

type UserRef = {
  id: string;
  username: string | null;
  avatarUrl: string | null;
  /** The profile page, null without a username. */
  htmlUrl: string | null;
};

export type WebhookRepository = {
  id: string;
  fullName: string;
  description: string | null;
  visibility: (typeof schema.repository.$inferSelect)['visibility'];
  defaultBranch: string | null;
  htmlUrl: string;
};

type WebhookThread = {
  id: string;
  number: number;
  title: string;
  body: string | null;
  state: (typeof schema.issue.$inferSelect)['state'];
  author: UserRef | null;
  htmlUrl: string;
  /** A pull request's stack and its place there, null outside a stack; absent on an issue. */
  stack?: WebhookStack | null;
};

/** A stack as Ghost's webhooks describe it. */
export type WebhookStack = {
  number: number;
  baseRef: string;
  size: number;
  position: number;
};

/** The JSON a receiver gets for an event. Which optional fields are set depends on the event. */
/** A new base branch sits under `ref`, where GitHub puts it. */
export type WebhookChanges = Partial<
  Record<
    | 'title'
    | 'body'
    | 'name'
    | 'color'
    | 'description'
    | 'visibility'
    | 'defaultBranch'
    | 'isDraft'
    | 'isPrerelease',
    FieldChange
  >
> & { base?: { ref: FieldChange } };

export type WebhookBody = {
  event: Exclude<ReturnType<typeof webhookEventOf>, OwningAppEvent>;
  repository: WebhookRepository;
  sender: UserRef | null;
  createdAt: string;
  /** Only in what an app gets: the installation the event reached it through, by the id its token endpoint takes. */
  installation?: { id: number };
  issue?: WebhookThread;
  pullRequest?: WebhookThread;
  /** On `pull_request.stacked`: the stack as it was when the request joined. */
  stack?: WebhookStack;
  /** A line comment also carries its place in the diff, its thread and `numericId`, the id GitHub's REST layer takes. */
  comment?: {
    id: string;
    body: string;
    numericId?: number;
    path?: string;
    side?: (typeof schema.pullRequestReviewComment.$inferSelect)['side'];
    line?: number;
    startSide?: (typeof schema.pullRequestReviewComment.$inferSelect)['startSide'];
    startLine?: number | null;
    inReplyToId?: string | null;
  };
  /** `numericId` is the id GitHub's REST layer takes. */
  review?: {
    id: string;
    numericId: number;
    state: (typeof schema.pullRequestReview.$inferSelect)['state'];
    body: string | null;
    dismissalMessage: string | null;
  };
  /** On every `*.edited` event but a ruleset's: each field the edit changed, before and after. */
  changes?: WebhookChanges;
  assignee?: UserRef;
  requestedReviewer?: UserRef;
  requestedTeam?: { id: string; name: string; slug: string };
  member?: UserRef;
  label?: {
    id: string;
    name: string;
    description: string | null;
    color: string;
  };
  /** A deleted release carries only its id, tag and name. */
  release?: {
    id: string;
    tagName: string;
    name: string | null;
    body?: string | null;
    isDraft?: boolean;
    isPrerelease?: boolean;
    publishedAt?: Date | null;
    htmlUrl?: string;
  };
  status?: {
    id: string;
    sha: string;
    state: (typeof schema.commitStatus.$inferSelect)['state'];
    context: string;
    description: string | null;
    targetUrl: string | null;
    createdAt: string;
  };
  /** `numericId` is the id GitHub's REST layer takes. Output text is left out, as GitHub leaves it out of webhooks. */
  checkRun?: {
    id: string;
    numericId: number;
    suiteId: string;
    name: string;
    headSha: string;
    status: (typeof schema.checkRun.$inferSelect)['status'];
    conclusion: (typeof schema.checkRun.$inferSelect)['conclusion'];
    detailsUrl: string | null;
    startedAt: string | null;
    completedAt: string | null;
    output: { title: string | null; summary: string | null };
    app: { slug: string; name: string };
  };
  checkSuite?: {
    id: string;
    numericId: number;
    headSha: string;
    headBranch: string | null;
    status: (typeof schema.checkSuite.$inferSelect)['status'];
    conclusion: (typeof schema.checkSuite.$inferSelect)['conclusion'];
    app: { slug: string; name: string };
  };
  /** The action button someone pressed, by the identifier the app gave it. */
  requestedAction?: { identifier: string };
  fork?: WebhookRepository;
  /** The previous owner of a transferred repository. */
  from?: string;
  ref?: string;
  before?: string;
  after?: string;
  created?: boolean;
  deleted?: boolean;
  /** A synchronized request's push rewrote its branch. */
  forced?: boolean;
  commits?: Commit[];
};

/** What the app that owns a check run or suite gets when someone re-runs it, presses one of its buttons, or a push requests the suite. Always Ghost's JSON, whatever its URL, as installation events are. */
export type OwningAppWebhookBody = Omit<
  WebhookBody,
  'event' | 'installation'
> & {
  event: OwningAppEvent;
  installation: { id: number };
};

/** Sent on create and from the "Send test" button. */
export type WebhookPing = {
  event: 'ping';
  webhook: { id: string; url: string; events: string[] };
  repository?: { fullName: string };
  organization?: { slug: string };
  app?: { slug: string };
  createdAt: string;
};

/** What an app gets about one of its installations. `repositories` is set on create, for selected repositories, and on the two repository events. */
export type InstallationWebhookBody = {
  event: InstallationEvent;
  installation: {
    id: number;
    account: { login: string; type: 'user' | 'organization' };
    repositorySelection: 'all' | 'selected';
    permissions: Record<string, 'read' | 'write'>;
    events: string[];
  };
  repositories?: { id: string; fullName: string }[];
  sender: UserRef | null;
  createdAt: string;
};
