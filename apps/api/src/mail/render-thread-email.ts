import { render } from '@react-email/components';
import { createElement, type FunctionComponent } from 'react';

import type { ThreadTemplate } from './mail.service.js';
import ThreadAssigned from './templates/thread-assigned.js';
import ThreadComment from './templates/thread-comment.js';
import ThreadOpened from './templates/thread-opened.js';
import ThreadReviewRequested from './templates/thread-review-requested.js';
import ThreadReview from './templates/thread-review.js';
import ThreadState from './templates/thread-state.js';

// The context is built per template by NotifierService, the same untyped hand-off the mailer's template adapter gets.
const THREAD_TEMPLATES = {
  'thread-opened': ThreadOpened,
  'thread-comment': ThreadComment,
  'thread-review': ThreadReview,
  'thread-review-requested': ThreadReviewRequested,
  'thread-assigned': ThreadAssigned,
  'thread-state': ThreadState,
} as unknown as Record<
  ThreadTemplate,
  FunctionComponent<Record<string, unknown>>
>;

export async function renderThreadEmail(
  template: ThreadTemplate,
  context: Record<string, unknown>,
) {
  const element = createElement(THREAD_TEMPLATES[template], context);
  const [html, text] = await Promise.all([
    render(element),
    render(element, { plainText: true }),
  ]);
  return { html, text };
}
