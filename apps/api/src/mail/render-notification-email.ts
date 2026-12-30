import { render } from '@react-email/components';
import { createElement, type FunctionComponent } from 'react';

import type { NotificationTemplate } from './mail.service.js';
import Digest from './templates/digest.js';
import ReleasePublished from './templates/release-published.js';
import ThreadAssigned from './templates/thread-assigned.js';
import ThreadComment from './templates/thread-comment.js';
import ThreadLabeled from './templates/thread-labeled.js';
import ThreadOpened from './templates/thread-opened.js';
import ThreadReviewRequested from './templates/thread-review-requested.js';
import ThreadReview from './templates/thread-review.js';
import ThreadState from './templates/thread-state.js';

// The context is built per template by the services that send them, the same untyped hand-off the mailer's template adapter gets.
const TEMPLATES = {
  'thread-opened': ThreadOpened,
  'thread-comment': ThreadComment,
  'thread-review': ThreadReview,
  'thread-review-requested': ThreadReviewRequested,
  'thread-assigned': ThreadAssigned,
  'thread-state': ThreadState,
  'thread-labeled': ThreadLabeled,
  'release-published': ReleasePublished,
  digest: Digest,
} as unknown as Record<
  NotificationTemplate,
  FunctionComponent<Record<string, unknown>>
>;

export async function renderNotificationEmail(
  template: NotificationTemplate,
  context: Record<string, unknown>,
) {
  const element = createElement(TEMPLATES[template], context);
  const [html, text] = await Promise.all([
    render(element),
    render(element, { plainText: true }),
  ]);
  return { html, text };
}
