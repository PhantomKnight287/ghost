import type { WebhookBody, WebhookPing } from '../webhooks.js';
import { type DiffLine, textDiff } from './text-diff.js';

/** Who did it, linked to their profile where they have one. */
export type WebhookActor = {
  name: string;
  url: string | null;
  avatarUrl: string | null;
};

export type WebhookCommit = {
  sha: string;
  url: string;
  subject: string;
  author: string;
};

/** What a chat message says about an event, before a format escapes and shapes it. `action`, `excerpt` and commit subjects hold user text, unescaped. */
export type WebhookMessage = {
  /** The repository's or organization's name. */
  context: string;
  /** Null only for a ping, which nobody did. */
  actor: WebhookActor | null;
  /** What happened, after the actor's name: "opened issue #7: Bell count". */
  action: string;
  url: string | null;
  excerpt: string | null;
  /** What an edit did to a text; an excerpt beside it lists what else the edit changed. */
  diff: DiffLine[];
  /** Changed lines beyond those listed. */
  moreDiff: number;
  /** The newest commits of a push. */
  commits: WebhookCommit[];
  /** Commits pushed beyond those listed. */
  moreCommits: number;
  /** An RGB accent, the way GitHub colours its chat messages. */
  color: number;
  /** ISO 8601, when the event happened. */
  timestamp: string;
};

/** The actor and the action as one sentence, for formats with no author line. */
export function summaryOf({ actor, action }: WebhookMessage) {
  return actor ? `${actor.name} ${action}` : action;
}

export const moreDiffLines = (count: number) =>
  `and ${count} more changed ${count === 1 ? 'line' : 'lines'}`;

export const DIFF_MARKS = { added: '+', removed: '-', same: ' ' } as const;

/** Backticks in a row open or close a code block; with nothing visible between them they read the same and do neither. */
const keepApart = (text: string) => text.replace(/`(?=`)/g, '`\u200b');

/** A diff as a fenced block, for services that have them. `escape` is the service's own; backticks in a row inside the text would close the block early, so they are kept apart. */
export function diffBlock(
  { diff, moreDiff }: WebhookMessage,
  escape: (text: string) => string,
  language = '',
) {
  if (diff.length === 0) return [];
  return [
    `\`\`\`${language}`,
    ...diff.map(
      ({ kind, text }) => `${DIFF_MARKS[kind]} ${keepApart(escape(text))}`,
    ),
    '```',
    ...(moreDiff > 0 ? [moreDiffLines(moreDiff)] : []),
  ];
}

// Enough to see the point of a comment in a chat, short enough to keep a channel readable.
const EXCERPT_LENGTH = 500;

// A push lists this many commits; the rest are counted.
const LISTED_COMMITS = 5;

// GitHub's Primer colours: green for something new, purple for merged, red for gone, blue for code and talk, grey for edits.
const GREEN = 0x1f883d;
const PURPLE = 0x8250df;
const RED = 0xcf222e;
const BLUE = 0x0969da;
const GREY = 0x59636e;

const REVIEWS = {
  approved: ['approved', GREEN],
  changes_requested: ['requested changes on', RED],
  commented: ['reviewed', BLUE],
} as const;

/** Passing green, neutral and skipped grey, the rest red, as GitHub colours them. */
function conclusionColor(conclusion: string | null) {
  if (conclusion === 'success') return GREEN;
  if (conclusion === 'neutral' || conclusion === 'skipped' || !conclusion)
    return GREY;
  return RED;
}

export function messageOf(body: WebhookBody | WebhookPing): WebhookMessage {
  if (body.event === 'ping') {
    return {
      context: body.repository?.fullName ?? body.organization?.slug ?? '',
      actor: null,
      action: 'Ghost webhook connected',
      url: null,
      excerpt: `Events: ${body.webhook.events.join(', ')}`,
      diff: [],
      moreDiff: 0,
      commits: [],
      moreCommits: 0,
      color: BLUE,
      timestamp: body.createdAt,
    };
  }

  const { repository, sender } = body;
  const actor: WebhookActor = {
    name: sender?.username ?? 'Someone',
    url: sender?.htmlUrl ?? null,
    avatarUrl: sender?.avatarUrl ?? null,
  };
  const say = (
    action: string,
    color: number,
    url: string | null = repository.htmlUrl,
    excerpt: string | null = null,
  ): WebhookMessage => ({
    context: repository.fullName,
    actor,
    action,
    url,
    excerpt: !excerpt?.trim()
      ? null
      : excerpt.trim().length > EXCERPT_LENGTH
        ? `${excerpt.trim().slice(0, EXCERPT_LENGTH - 1)}…`
        : excerpt.trim(),
    diff: [],
    moreDiff: 0,
    commits: [],
    moreCommits: 0,
    color,
    timestamp: body.createdAt,
  });
  /** A message listing the pushed commits, linked to each one. */
  const pushed = (action: string, url: string): WebhookMessage => {
    const { commits = [] } = body;
    return {
      ...say(action, BLUE, url),
      commits: commits.slice(0, LISTED_COMMITS).map((commit) => ({
        sha: commit.sha,
        url: `${repository.htmlUrl}/commit/${commit.sha}`,
        subject: commit.subject,
        author: commit.authorName,
      })),
      moreCommits: Math.max(commits.length - LISTED_COMMITS, 0),
    };
  };

  const thread = body.issue ?? body.pullRequest;
  const about = thread
    ? `${body.pullRequest ? 'pull request' : 'issue'} #${thread.number}: ${thread.title}`
    : '';
  const onThread = (
    action: string,
    color: number,
    excerpt: string | null = null,
  ) => say(action, color, thread?.htmlUrl ?? repository.htmlUrl, excerpt);

  const { changes } = body;
  /** An edit's message, showing what it did to the text; `current` stands in when the event does not say, or the two cannot be compared. */
  const edited = (
    message: WebhookMessage,
    current: string | null = null,
  ): WebhookMessage => {
    const { lines, more } = changes?.body
      ? textDiff(asText(changes.body.from), asText(changes.body.to))
      : { lines: [], more: 0 };
    return lines.length > 0
      ? {
          ...message,
          // a fence left open above the diff would end where the diff's begins
          action: keepApart(message.action),
          excerpt: message.excerpt && keepApart(message.excerpt),
          diff: lines,
          moreDiff: more,
        }
      : {
          ...message,
          excerpt: message.excerpt ?? say('', GREY, null, current).excerpt,
        };
  };
  /** `Description: old → new` for each named field the edit changed. */
  const fields = (names: Record<string, string>) =>
    Object.entries(names)
      .flatMap(([field, name]) =>
        changes?.[field]
          ? [
              `${name}: ${asText(changes[field].from) || 'none'} → ${asText(changes[field].to) || 'none'}`,
            ]
          : [],
      )
      .join('\n');

  const reviewer = body.requestedReviewer?.username ?? body.requestedTeam?.name;

  switch (body.event) {
    case 'push': {
      const ref = body.ref ?? '';
      // `refs/heads/main` is the branch main, `refs/tags/v1` the tag v1.
      const [kind, name] = ref.startsWith('refs/tags/')
        ? ['tag', ref.slice('refs/tags/'.length)]
        : ['branch', ref.replace(/^refs\/heads\//, '')];
      if (body.deleted) return say(`deleted ${kind} ${name}`, RED);
      if (body.created)
        return say(
          `created ${kind} ${name}`,
          GREEN,
          `${repository.htmlUrl}/tree/${name}`,
        );
      const [only] = body.commits ?? [];
      return pushed(
        `pushed ${commitCount(body)} to ${name}`,
        body.commits?.length === 1
          ? `${repository.htmlUrl}/commit/${only.sha}`
          : `${repository.htmlUrl}/commits/${name}`,
      );
    }
    case 'issue.opened':
    case 'pull_request.opened':
      return onThread(`opened ${about}`, GREEN, thread?.body ?? null);
    case 'issue.edited':
    case 'pull_request.edited':
      return edited(
        onThread(editOf(body, about), GREY),
        changes?.body ? thread?.body : null,
      );
    case 'issue.closed':
    case 'pull_request.closed':
      return onThread(`closed ${about}`, RED);
    case 'issue.reopened':
    case 'pull_request.reopened':
      return onThread(`reopened ${about}`, GREEN);
    // Its page is gone, so link the issue list.
    case 'issue.deleted':
      return say(`deleted ${about}`, RED, `${repository.htmlUrl}/issues`);
    case 'issue.assigned':
      return onThread(`assigned ${body.assignee?.username} to ${about}`, GREY);
    case 'issue.unassigned':
      return onThread(
        `unassigned ${body.assignee?.username} from ${about}`,
        GREY,
      );
    case 'issue.labeled':
      return onThread(`added the label ${body.label?.name} to ${about}`, GREY);
    case 'issue.unlabeled':
      return onThread(
        `removed the label ${body.label?.name} from ${about}`,
        GREY,
      );
    case 'issue.pinned':
      return onThread(`pinned ${about}`, GREY);
    case 'issue.unpinned':
      return onThread(`unpinned ${about}`, GREY);
    case 'issue.commented':
      return onThread(
        `commented on ${about}`,
        BLUE,
        body.comment?.body ?? null,
      );
    case 'issue.comment_edited':
      return edited(
        onThread(`edited a comment on ${about}`, GREY),
        body.comment?.body,
      );
    case 'issue.comment_deleted':
      return onThread(`deleted a comment on ${about}`, RED);
    case 'pull_request.ready_for_review':
      return onThread(`marked ${about} ready for review`, GREEN);
    case 'pull_request.converted_to_draft':
      return onThread(`converted ${about} to a draft`, GREY);
    case 'pull_request.merged':
      return onThread(`merged ${about}`, PURPLE);
    case 'pull_request.stacked':
      return onThread(`added ${about} to stack #${body.stack?.number}`, GREY);
    case 'pull_request.rules_bypassed':
      return onThread(`bypassed ruleset requirements to merge ${about}`, RED);
    case 'pull_request.synchronized':
      return pushed(
        `${body.forced ? 'force-pushed' : 'pushed'} ${commitCount(body)} to ${about}`,
        thread?.htmlUrl ?? repository.htmlUrl,
      );
    case 'pull_request.reviewed': {
      const [verb, color] = REVIEWS[body.review?.state ?? 'commented'];
      return onThread(`${verb} ${about}`, color, body.review?.body ?? null);
    }
    case 'pull_request.review_dismissed':
      return onThread(
        `dismissed a review on ${about}`,
        GREY,
        body.review?.dismissalMessage ?? null,
      );
    case 'pull_request.review_edited':
      return edited(
        onThread(`edited a review on ${about}`, GREY),
        body.review?.body,
      );
    case 'pull_request.review_comment_edited':
      return edited(
        onThread(
          `edited a comment on ${body.comment?.path ?? 'the code'} in ${about}`,
          GREY,
        ),
        body.comment?.body,
      );
    case 'pull_request.review_requested':
      return onThread(`requested a review from ${reviewer} on ${about}`, BLUE);
    case 'pull_request.review_request_removed':
      return onThread(
        `removed a request for review from ${reviewer} on ${about}`,
        GREY,
      );
    case 'pull_request.review_commented':
      return onThread(
        `commented on ${body.comment?.path ?? 'the code'} in ${about}`,
        BLUE,
        body.comment?.body ?? null,
      );
    case 'pull_request_review_thread.resolved':
      return onThread(`resolved a conversation on ${about}`, GREY);
    case 'pull_request_review_thread.unresolved':
      return onThread(`unresolved a conversation on ${about}`, GREY);
    case 'label.edited':
      return say(
        changes?.name
          ? `renamed the label ${asText(changes.name.from)} to ${asText(changes.name.to)}`
          : `edited the label ${body.label?.name}`,
        GREY,
        `${repository.htmlUrl}/labels`,
        fields({ color: 'Color', description: 'Description' }),
      );
    case 'label.created':
    case 'label.deleted':
      return say(
        `${body.event.slice('label.'.length)} the label ${body.label?.name}`,
        body.event === 'label.created' ? GREEN : RED,
        `${repository.htmlUrl}/labels`,
      );
    case 'release.edited':
      return edited(
        say(
          `edited the release ${body.release?.name || body.release?.tagName}`,
          GREY,
          body.release?.htmlUrl,
          fields({
            name: 'Name',
            isDraft: 'Draft',
            isPrerelease: 'Pre-release',
            isLatest: 'Latest',
          }),
        ),
        changes && !changes.body ? null : body.release?.body,
      );
    case 'release.created':
    case 'release.published':
    case 'release.deleted':
      return say(
        `${body.event.slice('release.'.length)} the release ${body.release?.name || body.release?.tagName}`,
        body.event === 'release.deleted' ? RED : GREEN,
        body.release?.htmlUrl ?? `${repository.htmlUrl}/releases`,
        body.event === 'release.deleted' ? null : (body.release?.body ?? null),
      );
    case 'commit_status.created': {
      const { status } = body;
      if (!status) return say(`reported a commit status`, GREY);
      return say(
        `set ${status.context} to ${status.state} on ${status.sha.slice(0, 7)}`,
        status.state === 'success'
          ? GREEN
          : status.state === 'pending'
            ? GREY
            : RED,
        status.targetUrl ?? `${repository.htmlUrl}/commit/${status.sha}`,
        status.description,
      );
    }
    case 'check_run.created':
    case 'check_run.completed': {
      const { checkRun } = body;
      if (!checkRun) return say(`reported a check run`, GREY);
      const where = `${checkRun.app.slug} / ${checkRun.name} on ${checkRun.headSha.slice(0, 7)}`;
      return say(
        body.event === 'check_run.created'
          ? `started ${where}`
          : `finished ${where}: ${checkRun.conclusion}`,
        body.event === 'check_run.created'
          ? GREY
          : conclusionColor(checkRun.conclusion),
        checkRun.detailsUrl ??
          `${repository.htmlUrl}/commit/${checkRun.headSha}`,
        checkRun.output.title,
      );
    }
    case 'check_suite.completed': {
      const { checkSuite } = body;
      if (!checkSuite) return say(`finished a check suite`, GREY);
      return say(
        `finished the ${checkSuite.app.slug} checks on ${checkSuite.headSha.slice(0, 7)}: ${checkSuite.conclusion}`,
        conclusionColor(checkSuite.conclusion),
        `${repository.htmlUrl}/commit/${checkSuite.headSha}`,
      );
    }
    case 'star.created':
      return say(`starred ${repository.fullName}`, GREEN);
    case 'star.deleted':
      return say(`unstarred ${repository.fullName}`, GREY);
    case 'watch.started':
      return say(`started watching ${repository.fullName}`, GREEN);
    case 'fork.created':
      return say(
        `forked ${repository.fullName} to ${body.fork?.fullName}`,
        GREEN,
        body.fork?.htmlUrl,
      );
    case 'repository.edited':
      return say(
        changes?.name
          ? `renamed the repository ${asText(changes.name.from)} to ${asText(changes.name.to)}`
          : `edited the settings of ${repository.fullName}`,
        GREY,
        repository.htmlUrl,
        fields({
          description: 'Description',
          visibility: 'Visibility',
          defaultBranch: 'Default branch',
        }),
      );
    case 'repository.transferred':
      return say(`transferred ${repository.fullName} from ${body.from}`, GREY);
    case 'member.added':
      return say(
        `accepted the invitation to collaborate on ${repository.fullName}`,
        GREEN,
      );
    case 'member.removed':
      return say(`removed ${body.member?.username} as a collaborator`, RED);
    case 'repository_ruleset.created':
    case 'repository_ruleset.edited':
    case 'repository_ruleset.deleted':
      return say(
        `${body.event.slice('repository_ruleset.'.length)} a ruleset on ${repository.fullName}`,
        GREY,
      );
  }
}

function commitCount({ commits = [] }: WebhookBody) {
  return `${commits.length} ${commits.length === 1 ? 'commit' : 'commits'}`;
}

/** A changed value as chat text; a release's flags are yes or no. */
function asText(value: unknown) {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return typeof value === 'string' ? value : '';
}

/** Discord cuts a message's title at 256 characters, and a rename has two to fit. */
function shortTitle(value: unknown) {
  const title = asText(value);
  return title.length > 80 ? `${title.slice(0, 79)}…` : title;
}

/** What an edit of an issue or pull request did, short of its text: a rename, a new base, or both. */
function editOf({ changes, issue, pullRequest }: WebhookBody, about: string) {
  const thread = issue ?? pullRequest;
  const base =
    changes?.base &&
    `the base from ${asText(changes.base.from)} to ${asText(changes.base.to)}`;
  if (changes?.title)
    return `renamed ${pullRequest ? 'pull request' : 'issue'} #${thread?.number} from “${shortTitle(changes.title.from)}” to “${shortTitle(changes.title.to)}”${base ? ` and changed ${base}` : ''}`;
  return base ? `changed ${base} on ${about}` : `edited ${about}`;
}
