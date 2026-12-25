import { describe, expect, it } from 'vitest';

import type { WebhookBody } from '../webhooks.js';
import { webhookBodyRenderer } from './index.js';
import { messageOf, summaryOf } from './message.js';

const repository = {
  id: 'repo_1',
  fullName: 'ada/app',
  description: null,
  visibility: 'public' as const,
  defaultBranch: 'main',
  htmlUrl: 'https://ghost.test/ada/app',
};
const thread = {
  id: 'issue_1',
  number: 7,
  title: 'Bell count',
  body: 'The bell should count',
  state: 'open' as const,
  author: null,
  htmlUrl: 'https://ghost.test/ada/app/issues/7',
};
const ada = {
  id: 'user_1',
  username: 'ada',
  avatarUrl: 'https://ghost.test/api/users/avatars/user_1/a.png',
  htmlUrl: 'https://ghost.test/ada',
};
const body = (extra: Partial<WebhookBody>): WebhookBody => ({
  event: 'issue.opened',
  repository,
  sender: ada,
  createdAt: '2026-09-30T00:00:00.000Z',
  ...extra,
});
const commit = (n: number) => ({
  sha: `${n}`.repeat(40),
  authorName: 'Ada',
  authorEmail: 'ada@example.com',
  committedAt: '2026-09-30T00:00:00.000Z',
  authoredAt: '2026-09-30T00:00:00.000Z',
  committerName: 'Ada',
  committerEmail: 'ada@example.com',
  subject: `Commit ${n}`,
  body: '',
});
const opened = body({ issue: thread });
const sender = {
  name: 'Ghost',
  iconUrl: 'https://ghost.test/icons/icon-192.png',
};
const send = (url: string, sent: Parameters<typeof webhookBodyRenderer>[0]) =>
  webhookBodyRenderer(sent, sender)(url);

describe('render', () => {
  it.each([
    ['https://hooks.slack.com/services/T0/B0/x', 'slack'],
    ['https://discord.com/api/webhooks/1/x', 'discord'],
    ['https://discordapp.com/api/webhooks/1/x', 'discord'],
    ['https://canary.discord.com/api/webhooks/1/x', 'discord'],
    ['https://chat.googleapis.com/v1/spaces/AAA/messages?key=k', 'google chat'],
    ['https://contoso.webhook.office.com/webhookb2/x', 'teams'],
    [
      'https://default1.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/x/triggers/manual/paths/invoke',
      'teams',
    ],
    // Slack Workflow Builder wants its own variables, not a message
    ['https://hooks.slack.com/triggers/T0/1/x', 'ghost'],
    ['https://discord.com/channels/1/2', 'ghost'],
    ['https://prod-1.westus.logic.azure.com/workflows/x/triggers', 'ghost'],
    ['https://example.com/hooks.slack.com/services/x', 'ghost'],
    ['https://93.184.216.34/hook', 'ghost'],
  ])('sends %s as %s', (url, expected) => {
    const sent = JSON.parse(send(url, opened));
    const format =
      'embeds' in sent
        ? 'discord'
        : 'attachments' in sent
          ? 'teams'
          : 'unfurl_links' in sent
            ? 'slack'
            : 'text' in sent
              ? 'google chat'
              : 'ghost';
    expect(format).toBe(expected);
  });

  it('sends everything else Ghost’s own JSON', () => {
    expect(JSON.parse(send('https://93.184.216.34/hook', opened))).toEqual(
      opened,
    );
    expect(JSON.parse(send('not a url', opened))).toEqual(opened);
  });

  it('keeps user text from pinging a channel or forming a link', () => {
    const loud = body({
      issue: { ...thread, title: '<!channel> & <users/all> @everyone' },
    });

    expect(
      JSON.parse(send('https://hooks.slack.com/services/x', loud)),
    ).toEqual({
      username: 'Ghost',
      icon_url: 'https://ghost.test/icons/icon-192.png',
      text: [
        '[ada/app] <https://ghost.test/ada/app/issues/7|ada opened issue #7: &lt;!channel&gt; &amp; &lt;users/all&gt; @everyone>',
        '>The bell should count',
      ].join('\n'),
      unfurl_links: false,
    });
    expect(
      JSON.parse(send('https://discord.com/api/webhooks/1/x', loud)),
    ).toEqual({
      username: 'Ghost',
      avatar_url: 'https://ghost.test/icons/icon-192.png',
      allowed_mentions: { parse: [] },
      embeds: [
        {
          author: {
            name: 'ada',
            url: 'https://ghost.test/ada',
            icon_url: 'https://ghost.test/api/users/avatars/user_1/a.png',
          },
          title:
            '[ada/app] Opened issue #7: <!channel> & <users/all> @everyone',
          url: 'https://ghost.test/ada/app/issues/7',
          description: 'The bell should count',
          color: 0x1f883d,
          timestamp: '2026-09-30T00:00:00.000Z',
        },
      ],
    });
    expect(
      JSON.parse(send('https://chat.googleapis.com/v1/spaces/A/messages', loud))
        .text,
    ).toBe(
      [
        '*ada/app*',
        '<https://ghost.test/ada/app/issues/7|ada opened issue #7: ‹!channel› & ‹users/all› @everyone>',
        'The bell should count',
      ].join('\n'),
    );
  });

  it('sends a ping without a link, as a card in Teams', () => {
    const ping = {
      event: 'ping' as const,
      webhook: {
        id: 'whk_1',
        url: 'https://x.webhook.office.com/a',
        events: ['push'],
      },
      organization: { slug: 'acme' },
      createdAt: '2026-09-30T00:00:00.000Z',
    };
    const card = JSON.parse(send('https://x.webhook.office.com/a', ping))
      .attachments[0].content;

    expect(card.body.map((block: { text: string }) => block.text)).toEqual([
      'acme',
      'Ghost webhook connected',
      'Events: push',
    ]);
    expect(card.actions).toEqual([]);
    expect(
      JSON.parse(send('https://discord.com/api/webhooks/1/x', ping)).embeds[0],
    ).toEqual({
      title: '[acme] Ghost webhook connected',
      description: 'Events: push',
      color: 0x0969da,
      timestamp: '2026-09-30T00:00:00.000Z',
    });
    expect(
      JSON.parse(send('https://hooks.slack.com/services/x', ping)).text,
    ).toBe('[acme] Ghost webhook connected\n>Events: push');
    expect(
      JSON.parse(
        send('https://chat.googleapis.com/v1/spaces/A/messages', {
          ...ping,
          organization: undefined,
          repository: { fullName: 'ada/app' },
        }),
      ).text,
    ).toBe('*ada/app*\nGhost webhook connected\nEvents: push');
  });

  it('links each pushed commit, keeping its subject plain text', () => {
    const push = body({
      event: 'push',
      ref: 'refs/heads/main',
      commits: [{ ...commit(1), subject: 'Fix *all* [the] <!here> bugs' }],
    });
    const sha = '1'.repeat(40);
    const url = `${repository.htmlUrl}/commit/${sha}`;

    expect(
      JSON.parse(send('https://discord.com/api/webhooks/1/x', push)).embeds[0]
        .description,
    ).toBe(`[\`1111111\`](${url}) Fix \\*all\\* \\[the\\] <!here> bugs - Ada`);
    expect(
      JSON.parse(send('https://hooks.slack.com/services/x', push)).text,
    ).toBe(
      `[ada/app] <${url}|ada pushed 1 commit to main>\n><${url}|\`1111111\`> Fix *all* [the] &lt;!here&gt; bugs - Ada`,
    );
    expect(
      JSON.parse(send('https://chat.googleapis.com/v1/spaces/A/messages', push))
        .text,
    ).toBe(
      `*ada/app*\n<${url}|ada pushed 1 commit to main>\n<${url}|1111111> Fix *all* [the] ‹!here› bugs - Ada`,
    );
  });

  it('adds an Open button in Teams when there is somewhere to go', () => {
    const card = JSON.parse(
      send('https://x.webhook.office.com/a', body({ event: 'star.created' })),
    ).attachments[0].content;
    expect(card.actions).toEqual([
      { type: 'Action.OpenUrl', title: 'Open', url: repository.htmlUrl },
    ]);
    expect(card.body).toHaveLength(2);
  });
});

describe('messageOf', () => {
  const pull = { ...thread, htmlUrl: 'https://ghost.test/ada/app/pull/7' };
  const release = {
    id: 'release_1',
    tagName: 'v1',
    name: null,
    body: 'Notes',
    htmlUrl: 'https://ghost.test/ada/app/releases/tag/v1',
  };
  const status = {
    id: 'cst_1',
    sha: '76bb6d3'.padEnd(40, '0'),
    state: 'failure' as const,
    context: 'ci',
    description: 'Tests broke',
    targetUrl: 'https://ci.example.com/builds/42' as string | null,
    createdAt: '2026-09-30T00:00:00.000Z',
  };
  const checkRun = {
    id: 'crn_1',
    numericId: 7,
    suiteId: 'csu_1',
    name: 'test',
    headSha: '76bb6d3'.padEnd(40, '0'),
    status: 'completed' as const,
    conclusion: 'failure' as
      | 'success'
      | 'failure'
      | 'neutral'
      | 'cancelled'
      | 'skipped'
      | 'timed_out'
      | 'action_required'
      | null,
    detailsUrl: 'https://ci.example.com/runs/7' as string | null,
    startedAt: '2026-09-30T00:00:00.000Z',
    completedAt: '2026-09-30T00:01:00.000Z' as string | null,
    output: { title: '2 tests failed' as string | null, summary: null },
    app: { slug: 'ghost-ci', name: 'Ghost CI' },
  };
  const checkSuite = {
    id: 'csu_1',
    numericId: 3,
    headSha: '76bb6d3'.padEnd(40, '0'),
    headBranch: 'main' as string | null,
    status: 'completed' as const,
    conclusion: 'failure' as const,
    app: { slug: 'ghost-ci', name: 'Ghost CI' },
  };
  const label = {
    id: 'label_1',
    name: 'bug',
    description: null,
    color: 'ff0000',
  };
  const bob = {
    id: 'user_2',
    username: 'bob',
    avatarUrl: null,
    htmlUrl: 'https://ghost.test/bob',
  };
  const comment = { id: 'ic_1', body: 'On it' };
  const review = {
    id: 'prr_1',
    numericId: 1,
    state: 'changes_requested' as const,
    body: 'Almost',
    dismissalMessage: 'Stale',
  };

  it.each<[Partial<WebhookBody>, string, string | null, string | null]>([
    [
      { issue: thread },
      'ada opened issue #7: Bell count',
      thread.htmlUrl,
      'The bell should count',
    ],
    [
      { event: 'issue.edited', issue: thread },
      'ada edited issue #7: Bell count',
      thread.htmlUrl,
      null,
    ],
    [
      {
        event: 'issue.edited',
        issue: thread,
        changes: { title: { from: 'Bell', to: 'Bell count' } },
      },
      'ada renamed issue #7 from “Bell” to “Bell count”',
      thread.htmlUrl,
      null,
    ],
    [
      {
        event: 'pull_request.edited',
        pullRequest: pull,
        changes: { base: { ref: { from: 'dev', to: 'main' } } },
      },
      'ada changed the base from dev to main on pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      {
        event: 'pull_request.edited',
        pullRequest: pull,
        changes: {
          title: { from: 'Bell', to: 'Bell count' },
          base: { ref: { from: 'dev', to: 'main' } },
        },
      },
      'ada renamed pull request #7 from “Bell” to “Bell count” and changed the base from dev to main',
      pull.htmlUrl,
      null,
    ],
    [
      {
        event: 'label.edited',
        label,
        changes: {
          name: { from: 'defect', to: 'bug' },
          description: { from: null, to: 'Broken' },
        },
      },
      'ada renamed the label defect to bug',
      `${repository.htmlUrl}/labels`,
      'Description: none → Broken',
    ],
    [
      {
        event: 'repository.edited',
        changes: { visibility: { from: 'private', to: 'public' } },
      },
      'ada edited the settings of ada/app',
      repository.htmlUrl,
      'Visibility: private → public',
    ],
    [
      { event: 'issue.closed', pullRequest: pull },
      'ada closed pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'pull_request.opened', pullRequest: pull },
      'ada opened pull request #7: Bell count',
      pull.htmlUrl,
      'The bell should count',
    ],
    [
      { event: 'pull_request.edited', pullRequest: pull },
      'ada edited pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'pull_request.closed', pullRequest: pull },
      'ada closed pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'pull_request.reopened', pullRequest: pull },
      'ada reopened pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'issue.reopened', issue: thread },
      'ada reopened issue #7: Bell count',
      thread.htmlUrl,
      null,
    ],
    [
      { event: 'issue.assigned', issue: thread, assignee: bob },
      'ada assigned bob to issue #7: Bell count',
      thread.htmlUrl,
      null,
    ],
    [
      { event: 'issue.unassigned', issue: thread, assignee: bob },
      'ada unassigned bob from issue #7: Bell count',
      thread.htmlUrl,
      null,
    ],
    [
      { event: 'issue.labeled', issue: thread, label },
      'ada added the label bug to issue #7: Bell count',
      thread.htmlUrl,
      null,
    ],
    [
      { event: 'issue.unlabeled', issue: thread, label },
      'ada removed the label bug from issue #7: Bell count',
      thread.htmlUrl,
      null,
    ],
    [
      { event: 'issue.commented', pullRequest: pull, comment },
      'ada commented on pull request #7: Bell count',
      pull.htmlUrl,
      'On it',
    ],
    [
      { event: 'issue.comment_edited', issue: thread, comment },
      'ada edited a comment on issue #7: Bell count',
      thread.htmlUrl,
      'On it',
    ],
    [
      { event: 'issue.comment_deleted', issue: thread, comment },
      'ada deleted a comment on issue #7: Bell count',
      thread.htmlUrl,
      null,
    ],
    // The issue's own page is gone, so the message links the issue list.
    [
      { event: 'issue.deleted', issue: thread },
      'ada deleted issue #7: Bell count',
      'https://ghost.test/ada/app/issues',
      null,
    ],
    [
      { event: 'pull_request.ready_for_review', pullRequest: pull },
      'ada marked pull request #7: Bell count ready for review',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'pull_request.converted_to_draft', pullRequest: pull },
      'ada converted pull request #7: Bell count to a draft',
      pull.htmlUrl,
      null,
    ],
    [
      {
        event: 'pull_request.synchronized',
        pullRequest: pull,
        forced: true,
        commits: [commit(3)],
      },
      'ada force-pushed 1 commit to pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'pull_request.merged', pullRequest: pull },
      'ada merged pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      {
        event: 'pull_request.stacked',
        pullRequest: pull,
        stack: { number: 9, baseRef: 'main', size: 2, position: 2 },
      },
      'ada added pull request #7: Bell count to stack #9',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'pull_request.reviewed', pullRequest: pull, review },
      'ada requested changes on pull request #7: Bell count',
      pull.htmlUrl,
      'Almost',
    ],
    [
      {
        event: 'pull_request.review_requested',
        pullRequest: pull,
        requestedReviewer: bob,
      },
      'ada requested a review from bob on pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      {
        event: 'pull_request.review_request_removed',
        pullRequest: pull,
        requestedTeam: { id: 'team1', name: 'Reviewers', slug: 'reviewers' },
      },
      'ada removed a request for review from Reviewers on pull request #7: Bell count',
      pull.htmlUrl,
      null,
    ],
    [
      { event: 'pull_request.review_dismissed', pullRequest: pull, review },
      'ada dismissed a review on pull request #7: Bell count',
      pull.htmlUrl,
      'Stale',
    ],
    [
      {
        event: 'pull_request.review_commented',
        pullRequest: pull,
        comment: { ...comment, path: 'bell.ts' },
      },
      'ada commented on bell.ts in pull request #7: Bell count',
      pull.htmlUrl,
      'On it',
    ],
    [
      {
        event: 'pull_request.review_comment_edited',
        pullRequest: pull,
        comment: { ...comment, path: 'bell.ts' },
      },
      'ada edited a comment on bell.ts in pull request #7: Bell count',
      pull.htmlUrl,
      'On it',
    ],
    [
      { event: 'label.created', label },
      'ada created the label bug',
      `${repository.htmlUrl}/labels`,
      null,
    ],
    [
      { event: 'label.edited', label },
      'ada edited the label bug',
      `${repository.htmlUrl}/labels`,
      null,
    ],
    [
      { event: 'label.deleted', label },
      'ada deleted the label bug',
      `${repository.htmlUrl}/labels`,
      null,
    ],
    [
      { event: 'release.created', release },
      'ada created the release v1',
      release.htmlUrl,
      'Notes',
    ],
    [
      { event: 'release.published', release: { ...release, name: 'One' } },
      'ada published the release One',
      release.htmlUrl,
      'Notes',
    ],
    [
      { event: 'release.edited', release },
      'ada edited the release v1',
      release.htmlUrl,
      'Notes',
    ],
    [
      {
        event: 'release.deleted',
        release: { id: 'release_1', tagName: 'v1', name: null },
      },
      'ada deleted the release v1',
      `${repository.htmlUrl}/releases`,
      null,
    ],
    [
      { event: 'commit_status.created', status },
      'ada set ci to failure on 76bb6d3',
      status.targetUrl,
      'Tests broke',
    ],
    [
      {
        event: 'commit_status.created',
        status: { ...status, targetUrl: null, description: null },
      },
      'ada set ci to failure on 76bb6d3',
      `${repository.htmlUrl}/commit/${status.sha}`,
      null,
    ],
    [
      { event: 'commit_status.created' },
      'ada reported a commit status',
      repository.htmlUrl,
      null,
    ],
    [
      {
        event: 'check_run.created',
        checkRun: { ...checkRun, status: 'queued', conclusion: null },
      },
      'ada started ghost-ci / test on 76bb6d3',
      checkRun.detailsUrl,
      '2 tests failed',
    ],
    [
      { event: 'check_run.completed', checkRun },
      'ada finished ghost-ci / test on 76bb6d3: failure',
      checkRun.detailsUrl,
      '2 tests failed',
    ],
    [
      {
        event: 'check_run.completed',
        checkRun: { ...checkRun, detailsUrl: null },
      },
      'ada finished ghost-ci / test on 76bb6d3: failure',
      `${repository.htmlUrl}/commit/${checkRun.headSha}`,
      '2 tests failed',
    ],
    [
      { event: 'check_suite.completed', checkSuite },
      'ada finished the ghost-ci checks on 76bb6d3: failure',
      `${repository.htmlUrl}/commit/${checkSuite.headSha}`,
      null,
    ],
    [
      { event: 'check_run.completed' },
      'ada reported a check run',
      repository.htmlUrl,
      null,
    ],
    [
      { event: 'star.created' },
      'ada starred ada/app',
      repository.htmlUrl,
      null,
    ],
    [
      { event: 'star.deleted' },
      'ada unstarred ada/app',
      repository.htmlUrl,
      null,
    ],
    [
      { event: 'watch.started' },
      'ada started watching ada/app',
      repository.htmlUrl,
      null,
    ],
    [
      {
        event: 'fork.created',
        fork: {
          ...repository,
          fullName: 'bob/app',
          htmlUrl: 'https://ghost.test/bob/app',
        },
      },
      'ada forked ada/app to bob/app',
      'https://ghost.test/bob/app',
      null,
    ],
    [
      { event: 'repository.edited' },
      'ada edited the settings of ada/app',
      repository.htmlUrl,
      null,
    ],
    [
      { event: 'repository.transferred', from: 'bob' },
      'ada transferred ada/app from bob',
      repository.htmlUrl,
      null,
    ],
    [
      { event: 'member.added' },
      'ada accepted the invitation to collaborate on ada/app',
      repository.htmlUrl,
      null,
    ],
    [
      { event: 'member.removed', member: bob },
      'ada removed bob as a collaborator',
      repository.htmlUrl,
      null,
    ],
    [
      {
        event: 'push',
        ref: 'refs/heads/main',
        created: false,
        deleted: false,
        commits: [commit(1)],
      },
      'ada pushed 1 commit to main',
      `${repository.htmlUrl}/commit/${'1'.repeat(40)}`,
      null,
    ],
    [
      {
        event: 'push',
        ref: 'refs/heads/main',
        commits: [commit(1), commit(2)],
      },
      'ada pushed 2 commits to main',
      `${repository.htmlUrl}/commits/main`,
      null,
    ],
    [
      {
        event: 'push',
        ref: 'refs/tags/v1',
        created: true,
        deleted: false,
        commits: [],
      },
      'ada created tag v1',
      `${repository.htmlUrl}/tree/v1`,
      null,
    ],
    [
      {
        event: 'push',
        ref: 'refs/heads/old',
        created: false,
        deleted: true,
        commits: [],
      },
      'ada deleted branch old',
      repository.htmlUrl,
      null,
    ],
    [
      { event: 'issue.opened', issue: thread, sender: null },
      'Someone opened issue #7: Bell count',
      thread.htmlUrl,
      'The bell should count',
    ],
  ])('describes %o', (extra, summary, url, excerpt) => {
    const message = messageOf(body(extra));
    expect(message.context).toBe('ada/app');
    expect(summaryOf(message)).toBe(summary);
    expect(message.url).toBe(url);
    expect(message.excerpt).toBe(excerpt);
  });

  it.each([
    ['success', 0x1f883d],
    ['failure', 0xcf222e],
    ['error', 0xcf222e],
    ['pending', 0x59636e],
  ] as const)('colours a %s status', (state, color) => {
    expect(
      messageOf(
        body({ event: 'commit_status.created', status: { ...status, state } }),
      ).color,
    ).toBe(color);
  });

  it.each([
    ['success', 0x1f883d],
    ['neutral', 0x59636e],
    ['skipped', 0x59636e],
    ['failure', 0xcf222e],
    ['timed_out', 0xcf222e],
    ['action_required', 0xcf222e],
  ] as const)('colours a %s check run', (conclusion, color) => {
    expect(
      messageOf(
        body({
          event: 'check_run.completed',
          checkRun: { ...checkRun, conclusion },
        }),
      ).color,
    ).toBe(color);
  });

  it('lists the first commits of a big push and counts the rest', () => {
    const { commits, moreCommits } = messageOf(
      body({
        event: 'push',
        ref: 'refs/heads/main',
        commits: [1, 2, 3, 4, 5, 6, 7].map(commit),
      }),
    );
    expect(commits).toHaveLength(5);
    expect(commits[0]).toEqual({
      sha: '1'.repeat(40),
      url: `${repository.htmlUrl}/commit/${'1'.repeat(40)}`,
      subject: 'Commit 1',
      author: 'Ada',
    });
    expect(moreCommits).toBe(2);
  });

  it('shows an edited text as a diff in place of an excerpt, falling back to it without `changes`', () => {
    const edited = {
      event: 'issue.comment_edited' as const,
      issue: thread,
      comment: { id: 'ic_1', body: 'On it now' },
    };
    expect(
      messageOf(
        body({
          ...edited,
          changes: { body: { from: 'On it', to: 'On it now' } },
        }),
      ),
    ).toMatchObject({
      excerpt: null,
      diff: [
        { kind: 'removed', text: 'On it' },
        { kind: 'added', text: 'On it now' },
      ],
      moreDiff: 0,
    });
    expect(messageOf(body(edited))).toMatchObject({
      excerpt: 'On it now',
      diff: [],
    });
  });

  it('shows what else a release edit changed beside its notes', () => {
    const sent = body({
      event: 'release.edited',
      release: {
        id: 'rel_1',
        tagName: 'v1',
        name: 'One',
        body: 'New notes',
        isDraft: false,
        isPrerelease: false,
        publishedAt: null,
        htmlUrl: `${repository.htmlUrl}/releases/tag/v1`,
      },
      changes: {
        body: { from: 'Notes', to: 'New notes' },
        isDraft: { from: true, to: false },
      },
    });
    expect(messageOf(sent)).toMatchObject({
      excerpt: 'Draft: yes → no',
      diff: [
        { kind: 'removed', text: 'Notes' },
        { kind: 'added', text: 'New notes' },
      ],
    });
    expect(
      JSON.parse(send('https://discord.com/api/webhooks/1/x', sent)).embeds[0]
        .description,
    ).toBe('Draft: yes → no\n```diff\n- Notes\n+ New notes\n```');
  });

  it('stays within what Discord accepts and closes any fence above the diff', () => {
    const ticks = '`'.repeat(200);
    const described = (lines: number) =>
      JSON.parse(
        send(
          'https://discord.com/api/webhooks/1/x',
          body({
            event: 'release.edited',
            changes: {
              name: { from: ticks, to: ticks.slice(1) },
              body: {
                from: '',
                to: Array.from({ length: lines }, () => ticks).join('\n'),
              },
            },
          }),
        ),
      ).embeds[0].description;
    expect(described(12).length).toBeLessThanOrEqual(4096);
    expect(described(1)).toContain('Name: ');
    expect(described(1).match(/```/g)).toHaveLength(2);
  });

  it("keeps both titles of a rename within Discord's limit", () => {
    const { action } = messageOf(
      body({
        event: 'issue.edited',
        issue: thread,
        changes: { title: { from: 'a'.repeat(200), to: 'b'.repeat(200) } },
      }),
    );
    expect(action.length).toBeLessThan(200);
    expect(action).toContain(`“${'b'.repeat(79)}…”`);
  });

  describe('a diff in each service', () => {
    const sent = body({
      event: 'issue.edited',
      issue: thread,
      changes: { body: { from: 'old', to: '````` <!channel> <users/all>' } },
    });
    const fence = '`\u200b`\u200b`\u200b`\u200b`';

    it('is a coloured block in Discord that the text cannot close', () => {
      expect(
        JSON.parse(send('https://discord.com/api/webhooks/1/x', sent)).embeds[0]
          .description,
      ).toBe(`\`\`\`diff\n- old\n+ ${fence} <!channel> <users/all>\n\`\`\``);
    });

    it('pings nobody in Slack or Google Chat', () => {
      expect(
        JSON.parse(send('https://hooks.slack.com/services/T0/B0/x', sent)).text,
      ).toContain(
        `\`\`\`\n- old\n+ ${fence} &lt;!channel&gt; &lt;users/all&gt;\n\`\`\``,
      );
      expect(
        JSON.parse(
          send('https://chat.googleapis.com/v1/spaces/x/messages', sent),
        ).text,
      ).toContain(`+ ${fence} ‹!channel› ‹users/all›`);
    });

    it('is coloured lines in Teams', () => {
      const card = JSON.parse(
        send('https://ghost.webhook.office.com/webhookb2/x', sent),
      ).attachments[0].content;
      expect(
        card.body
          .filter((block: { type: string }) => block.type === 'RichTextBlock')
          .map(
            (block: { inlines: { text: string; color: string }[] }) =>
              block.inlines[0],
          ),
      ).toMatchObject([
        { text: '- old', color: 'Attention' },
        { text: '+ ````` <!channel> <users/all>', color: 'Good' },
      ]);
    });
  });

  it('cuts a long excerpt short', () => {
    const { excerpt } = messageOf(
      body({ issue: { ...thread, body: 'x'.repeat(2000) } }),
    );
    expect(excerpt).toHaveLength(500);
    expect(excerpt?.endsWith('…')).toBe(true);
  });
});
