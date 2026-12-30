import { Text } from '@react-email/components';

import { text } from '../components/layout.js';
import {
  kindOf,
  previewThread,
  ThreadEmail,
  type ThreadProps,
} from '../components/thread.js';

interface ThreadLabeledProps extends ThreadProps {
  label: string;
}

export default function ThreadLabeled({
  label,
  ...thread
}: ThreadLabeledProps) {
  return (
    <ThreadEmail
      thread={thread}
      preview={`${thread.actor} labeled #${thread.number} in ${thread.repository} ${label}`}
    >
      <Text style={text.paragraph}>
        <span style={text.strong}>{thread.actor}</span> labeled this{' '}
        {kindOf(thread)} <span style={text.strong}>{label}</span>.
      </Text>
    </ThreadEmail>
  );
}

ThreadLabeled.PreviewProps = {
  ...previewThread,
  reason: 'watching',
  label: 'security',
} satisfies ThreadLabeledProps;
