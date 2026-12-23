import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../../domain/errors.js';

export class ContentEditNotFoundError extends DomainError {
  status: number = HttpStatus.NOT_FOUND;

  constructor() {
    super('Revision not found');
  }
}

export class NotRevisionAuthorError extends DomainError {
  status: number = HttpStatus.FORBIDDEN;

  constructor() {
    super('Only its author or an admin can delete a revision');
  }
}
