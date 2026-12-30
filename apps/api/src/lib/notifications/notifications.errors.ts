import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../../domain/errors.js';

export class NotificationNotFoundError extends DomainError {
  status: number = HttpStatus.NOT_FOUND;

  constructor() {
    super('Notification not found');
  }
}

export class InvalidQuietHoursError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('Quiet hours need a start and an end that differ, or neither');
  }
}

export class InvalidMuteError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('Muting until a date needs a date in the future');
  }
}

export class InvalidUnsubscribeTokenError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super('This unsubscribe link is not valid');
  }
}

export class NotificationAddressError extends DomainError {
  status: number = HttpStatus.UNPROCESSABLE_ENTITY;

  constructor() {
    super('Choose one of your verified addresses');
  }
}
