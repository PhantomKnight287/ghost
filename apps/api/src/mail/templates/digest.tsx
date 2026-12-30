import { Link, Section, Text } from '@react-email/components';

import type { EmailReason } from '../../lib/notifications/email-choice.js';
import { ActionButton, EmailLayout, text } from '../components/layout.js';
import { brand, mono } from '../components/theme.js';
import { SettingsLink } from '../components/thread.js';

const DID: Record<string, string> = {
  'issue.opened': 'opened this',
  'issue.commented': 'commented',
  'issue.closed': 'closed this',
  'issue.reopened': 'reopened this',
  'issue.assigned': 'assigned someone',
  'issue.labeled': 'labeled this',
  'issue.edited': 'added a mention',
  'issue.comment_edited': 'added a mention',
  'pull_request.merged': 'merged this',
  'pull_request.reviewed': 'reviewed this',
  'pull_request.review_commented': 'replied to a review',
  'pull_request.review_requested': 'requested a review',
  'pull_request.review_edited': 'added a mention',
  'pull_request.review_comment_edited': 'added a mention',
  'release.published': 'published this release',
};

const BECAUSE: Record<EmailReason, string> = {
  assigned: 'you are assigned',
  mentioned: 'you were mentioned',
  team_mentioned: 'a team you are on was mentioned',
  review_requested: 'your review was requested',
  participating: 'you took part in it',
  watching: 'you follow it',
};

interface DigestProps {
  appUrl: string;
  threads: {
    repository: string;
    /** Null for a release. */
    number: number | null;
    title: string;
    /** Relative to the app. */
    path: string;
    /** Oldest first. */
    events: { actor: string; eventType: string }[];
    /** Why the reader hears of it. */
    reasons: EmailReason[];
  }[];
  /** How many more threads there are than `threads` lists. */
  unlisted: number;
}

export default function Digest({ appUrl, threads, unlisted }: DigestProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      heading="What you missed"
      preview={threads.map(({ title }) => title).join(', ')}
    >
      {threads.map(({ repository, number, title, path, events, reasons }) => (
        <Section key={path} style={{ margin: '0 0 16px' }}>
          <Text style={{ ...text.muted, fontFamily: mono }}>
            {repository}
            {number === null ? '' : ` #${number}`}
          </Text>
          <Text style={{ ...text.paragraph, margin: 0 }}>
            <Link
              href={`${appUrl}${path}`}
              style={{ ...text.strong, color: brand.primary }}
            >
              {title}
            </Link>
          </Text>
          <Text style={text.muted}>
            {[
              ...new Set(
                events.map(
                  ({ actor, eventType }) =>
                    `${actor} ${DID[eventType] ?? 'updated this'}`,
                ),
              ),
            ].join(', ')}
            . Sent because{' '}
            {reasons.map((reason) => BECAUSE[reason]).join(' and ')}.
          </Text>
        </Section>
      ))}
      {unlisted > 0 && (
        <Text style={text.paragraph}>And {unlisted} more in your inbox.</Text>
      )}
      <ActionButton href={`${appUrl}/notifications`}>
        Open your inbox
      </ActionButton>
      <Text style={text.muted}>
        Ghost held these for your digest or quiet hours. Change either, or what
        emails you, in your <SettingsLink appUrl={appUrl} />.
      </Text>
    </EmailLayout>
  );
}

Digest.PreviewProps = {
  appUrl: 'http://localhost:3000',
  threads: [
    {
      repository: 'alice/ghost',
      number: 42,
      title: 'Render notifications in the header',
      path: '/alice/ghost/issues/42',
      events: [
        { actor: 'bob', eventType: 'issue.commented' },
        { actor: 'bob', eventType: 'issue.commented' },
        { actor: 'carol', eventType: 'issue.closed' },
      ],
      reasons: ['mentioned', 'watching'],
    },
    {
      repository: 'alice/ghost',
      number: null,
      title: 'v1.2.0',
      path: '/alice/ghost/releases/tag/v1.2.0',
      events: [{ actor: 'alice', eventType: 'release.published' }],
      reasons: ['watching'],
    },
  ],
  unlisted: 3,
} satisfies DigestProps;
