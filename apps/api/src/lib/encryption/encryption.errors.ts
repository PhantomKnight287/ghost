import { HttpStatus } from '@nestjs/common';

import { DomainError } from '../../domain/errors.js';

export const LOST_MASTER_KEY_GUIDE =
  'https://docs.ghost.procrastinator.fyi/self-hosting/configuration#after-losing-the-master-key';

export class MasterKeyNotConfiguredError extends DomainError {
  status: number = HttpStatus.SERVICE_UNAVAILABLE;

  constructor() {
    super(
      'Secrets are not set up on this instance. An administrator needs to set SECRETS_MASTER_KEY to 32 random bytes, encoded as base64.',
    );
  }
}

export class UnknownMasterKeyError extends DomainError {
  status: number = HttpStatus.SERVICE_UNAVAILABLE;

  constructor(masterKeyId: string) {
    super(
      `These secrets are encrypted with master key ${masterKeyId}, which is not configured, so none can be read or saved. An administrator needs to set SECRETS_MASTER_KEY_PREVIOUS to that key or, if it is lost, follow ${LOST_MASTER_KEY_GUIDE}`,
    );
  }
}

/** Stops the API from starting: treated as unset, a mistyped key would go unnoticed until someone saves a secret. */
export class InvalidMasterKeyError extends Error {
  constructor(variable: string) {
    super(
      `${variable} is set but is not 32 bytes of base64. Generate a key with: openssl rand -base64 32`,
    );
  }
}

export class NoMasterKeyToReplaceError extends DomainError {
  status: number = HttpStatus.SERVICE_UNAVAILABLE;

  constructor() {
    super(
      'SECRETS_MASTER_KEY_PREVIOUS has to be the master key that SECRETS_MASTER_KEY replaces, but it is missing or the same key. Do not delete either key. After changing them, restart the API and run this again.',
    );
  }
}

export class DataKeyNotFoundError extends DomainError {
  status: number = HttpStatus.INTERNAL_SERVER_ERROR;

  constructor() {
    super(
      'This repository or organization has no data key, so the secrets it stored earlier cannot be read. Save each of them again.',
    );
  }
}

export class SecretUnreadableError extends DomainError {
  status: number = HttpStatus.INTERNAL_SERVER_ERROR;

  constructor(name: string, cause: unknown) {
    super(
      `The secret ${name} cannot be decrypted, because the key it was encrypted with was replaced or its stored value was changed. Save it again.`,
      { cause },
    );
  }
}
