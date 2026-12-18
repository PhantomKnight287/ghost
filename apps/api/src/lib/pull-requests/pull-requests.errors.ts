import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../../domain/errors.js';

export class PullRequestNotFoundError extends DomainError {
  status: number = HttpStatus.NOT_FOUND;

  constructor() {
    super('Pull request not found');
  }
}

export class PullRequestAlreadyOpenError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor(number: number) {
    super(`These branches already have an open pull request: #${number}`);
  }
}

export class SameBranchPullRequestError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('A pull request cannot merge a branch into itself');
  }
}

export class BaseIsHeadError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor() {
    super('The base branch cannot be the head branch');
  }
}

export class UnrelatedHistoriesError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('These branches share no common history');
  }
}

export class PullRequestNotOpenError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  /** `number` names another request of the merging group. */
  constructor(state: string, number?: number) {
    super(
      `${number ? `Pull request #${number}` : 'This pull request'} is ${state}`,
    );
  }
}

export class PullRequestConflictError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor(readonly paths: string[]) {
    super(
      paths.length > 0
        ? `This pull request has conflicts in ${paths.join(', ')} that must be resolved locally`
        : 'This pull request has conflicts that must be resolved locally',
    );
  }
}

export class NothingToMergeError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor(number?: number) {
    super(
      `The base branch already contains every commit from ${number ? `the head branch of pull request #${number}` : 'the head branch'}`,
    );
  }
}

export class UnrelatedRepositoriesError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super(
      'A pull request must come from the repository itself or a fork of it',
    );
  }
}

/** A closed request whose head repository was deleted: its commits went with it. */
export class PullRequestHeadDeletedError extends DomainError {
  status: number = HttpStatus.GONE;

  constructor() {
    super(
      'The repository this pull request came from was deleted, and its changes with it',
    );
  }
}

export class PullRequestDraftError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor(number?: number) {
    super(
      `${number ? `Pull request #${number}` : 'This pull request'} is a draft; mark it ready for review before merging`,
    );
  }
}

export class OwnPullRequestReviewError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('You cannot approve or request changes on your own pull request');
  }
}

export class EmptyReviewError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('A comment review needs a body or at least one line comment');
  }
}

export class ReviewLineNotInDiffError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor(path: string, line: number) {
    super(`${path}:${line} is not part of this pull request's diff`);
  }
}

export class ReviewCommitNotInPullRequestError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor(commitSha: string) {
    super(`${commitSha} is not a commit of this pull request`);
  }
}

export class PendingReviewExistsError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor() {
    super('You already have a pending review on this pull request');
  }
}

export class InvalidLineRangeError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('A comment on several lines must start before it ends');
  }
}

export class SuggestionOutdatedError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super(
      'The branch has moved on since this suggestion was made, so it no longer applies',
    );
  }
}

export class SuggestionNotApplicableError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor(reason: string) {
    super(reason);
  }
}

export class ReviewNotFoundError extends DomainError {
  status: number = HttpStatus.NOT_FOUND;

  constructor() {
    super('Review not found');
  }
}

export class ReviewCommentNotFoundError extends DomainError {
  status: number = HttpStatus.NOT_FOUND;

  constructor() {
    super('Review comment not found');
  }
}

export class ReviewThreadReplyError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor() {
    super('Only the first comment of a thread can resolve it; this is a reply');
  }
}

export class ReviewNotDismissableError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super(
      'Only an approval or a request for changes that still counts can be dismissed',
    );
  }
}

export class PendingReviewReplyError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super('Submit your review before replying to its comments');
  }
}

export class ReviewerNotFoundError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor(name: string) {
    super(`Could not resolve to a user or team named ${name}`);
  }
}

export class ReviewerNotEligibleError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor(name: string) {
    super(`${name} cannot be requested to review this pull request`);
  }
}

export class TooManyReviewersError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor() {
    super('At most 15 reviewers can be requested at once');
  }
}

export class FileNotInPullRequestError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor(path: string) {
    super(`${path} is not part of this pull request's diff`);
  }
}

/** The head is no longer the one the caller saw or the merge was built from. */
export class PullRequestHeadMovedError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor(number?: number) {
    super(
      `${number ? `The head branch of pull request #${number}` : 'Head branch'} was modified. Review and try the merge again.`,
    );
  }
}

/** The base an unstacked request targets changed after its merge was built against the old one. */
export class PullRequestBaseChangedError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super('Base branch was modified. Review and try the merge again.');
  }
}

export class PullRequestMovedError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super(
      'This pull request has changed since its files were listed; list them again',
    );
  }
}
