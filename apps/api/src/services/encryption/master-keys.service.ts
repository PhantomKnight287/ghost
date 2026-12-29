import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { aesKey, seal, unseal } from '../../lib/encryption/aes-gcm.js';
import {
  type DataKeyOwner,
  ownerContext,
} from '../../lib/encryption/data-key-owner.js';
import {
  InvalidMasterKeyError,
  MasterKeyNotConfiguredError,
  UnknownMasterKeyError,
} from '../../lib/encryption/encryption.errors.js';

type MasterKey = { id: string; key: Buffer };

/** Wraps data keys with the instance's master key, and unwraps those that the previous master key wrapped until a rotation has rewrapped them (docs/0049). */
@Injectable()
export class MasterKeysService {
  private readonly configured: MasterKey | undefined;
  private readonly previous: MasterKey | undefined;

  constructor(config: ConfigService) {
    this.configured = masterKey(config, 'SECRETS_MASTER_KEY');
    this.previous = masterKey(config, 'SECRETS_MASTER_KEY_PREVIOUS');
  }

  get current() {
    if (!this.configured) throw new MasterKeyNotConfiguredError();
    return this.configured;
  }

  get isReplacing() {
    return !!this.previous && this.previous.id !== this.current.id;
  }

  has(masterKeyId: string) {
    return !!this.find(masterKeyId);
  }

  wrap(owner: DataKeyOwner, dataKey: Buffer) {
    const { id, key } = this.current;
    return {
      wrappedKey: seal(key, dataKey, ownerContext(owner)),
      masterKeyId: id,
    };
  }

  unwrap(
    owner: DataKeyOwner,
    { wrappedKey, masterKeyId }: { wrappedKey: string; masterKeyId: string },
  ) {
    const wrappedWith = this.find(masterKeyId);
    if (!wrappedWith) throw new UnknownMasterKeyError(masterKeyId);
    return unseal(wrappedWith.key, wrappedKey, ownerContext(owner));
  }

  private find(masterKeyId: string) {
    return [this.configured, this.previous].find(
      (candidate) => candidate?.id === masterKeyId,
    );
  }
}

/** The id is derived from the key, so a key keeps its id when it becomes SECRETS_MASTER_KEY_PREVIOUS. */
function masterKey(
  config: ConfigService,
  variable: string,
): MasterKey | undefined {
  const value = config.get<string>(variable);
  if (!value) return undefined;
  const key = aesKey(value);
  if (!key) throw new InvalidMasterKeyError(variable);
  return {
    id: createHash('sha256').update(key).digest('hex').slice(0, 16),
    key,
  };
}
