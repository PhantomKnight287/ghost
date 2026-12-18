import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../../domain/errors.js';

export class StackNotFoundError extends DomainError {
  status: number = HttpStatus.NOT_FOUND;

  constructor() {
    super('Stack not found');
  }
}

export class InvalidStackError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;
}

export class StackBusyError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super('The stack is being modified by another request');
  }
}

/** Unstacking is refused once every entry is merged or merging. */
export class StackLockedError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;
}

export class StackedBaseChangeError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor() {
    super('Cannot change the base of a pull request in a stack');
  }
}

export class StackedLegacyMergeError extends DomainError {
  status: number = HttpStatus.METHOD_NOT_ALLOWED;

  constructor() {
    super(
      'Stacked pull requests must be merged with PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge-async',
    );
  }
}

export class MergeQueueUnavailableError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor() {
    super('This repository has no merge queue');
  }
}

/** The group a merge was built from is no longer what the stack holds, or a lone request joined a stack meanwhile. */
export class StackChangedError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super('The stack changed while the merge was being built; try again');
  }
}

/** A request of the group cannot merge as asked; merge-async answers 400 where the synchronous merge says 409. */
export class MergeNotReadyError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor(cause: DomainError) {
    super(cause.message, { cause });
  }
}

export class MergeAlreadyRequestedError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super('A merge of this pull request or its stack is already in progress');
  }
}

export class MergeRequestNotFoundError extends DomainError {
  status: number = HttpStatus.NOT_FOUND;

  constructor() {
    super('Merge request not found');
  }
}

/** Every connection that owns a running merge is taken; the merge is not queued. */
export class MergesBusyError extends DomainError {
  status: number = HttpStatus.SERVICE_UNAVAILABLE;

  constructor() {
    super('Too many merges are running; try again shortly');
  }
}

/** An upper stack entry whose head no longer holds the head of the entry below. */
export class StackNotRebasedError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor(number: number, below: number) {
    super(
      `Pull request #${number} is not based on the head of #${below}; rebase the stack`,
    );
  }
}

/** The connection holding a merge's lock dropped before the merge landed, so another instance may already be recording it as interrupted. */
export class MergeInterruptedError extends DomainError {
  status: number = HttpStatus.CONFLICT;

  constructor() {
    super('The merge was interrupted; try again.');
  }
}
