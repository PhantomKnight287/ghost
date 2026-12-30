import { Text } from '@react-email/components';

import { ActionButton, EmailLayout, text } from '../components/layout.js';
import { mono } from '../components/theme.js';
import { Quote, TurnOffWatch } from '../components/thread.js';

interface ReleasePublishedProps {
  appUrl: string;
  repository: string;
  tagName: string;
  title: string;
  body: string | null;
  /** The release's page, relative to the app. */
  path: string;
  actor: string;
}

export default function ReleasePublished({
  appUrl,
  repository,
  tagName,
  title,
  body,
  path,
  actor,
}: ReleasePublishedProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      heading={title}
      preview={`${actor} released ${title} in ${repository}`}
    >
      <Text style={{ ...text.muted, fontFamily: mono, margin: '-8px 0 16px' }}>
        {repository} {tagName}
      </Text>
      <Text style={text.paragraph}>
        <span style={text.strong}>{actor}</span> published this release.
      </Text>
      {body && <Quote>{body}</Quote>}
      <ActionButton href={`${appUrl}${path}`}>
        View release on Ghost
      </ActionButton>
      <Text style={text.muted}>
        You are watching {repository}.{' '}
        <TurnOffWatch appUrl={appUrl} repository={repository} />
      </Text>
    </EmailLayout>
  );
}

ReleasePublished.PreviewProps = {
  appUrl: 'http://localhost:3000',
  repository: 'alice/ghost',
  tagName: 'v1.2.0',
  title: 'Quieter notifications',
  body: 'Digests, quiet hours and per-label watches.',
  path: '/alice/ghost/releases/tag/v1.2.0',
  actor: 'bob',
} satisfies ReleasePublishedProps;
