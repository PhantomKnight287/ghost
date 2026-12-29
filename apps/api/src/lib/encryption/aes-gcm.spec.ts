import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { aesKey, seal, unseal } from './aes-gcm.js';

describe('aesKey', () => {
  it('takes only 32 bytes of base64', () => {
    const key = randomBytes(32);
    expect(aesKey(key.toString('base64'))).toEqual(key);
    expect(aesKey(randomBytes(16).toString('base64'))).toBeUndefined();
    expect(aesKey('')).toBeUndefined();
    expect(aesKey(undefined)).toBeUndefined();
  });
});

describe('seal', () => {
  const key = randomBytes(32);

  it.each(['hunter2', '', 'naïve 🔑\n'])('round-trips %j', (value) => {
    expect(unseal(key, seal(key, value, 'here'), 'here').toString()).toBe(
      value,
    );
  });

  it('uses a fresh nonce every time', () => {
    expect(seal(key, 'hunter2')).not.toBe(seal(key, 'hunter2'));
  });

  // The value TestOpenSecretSealedByTheAPI in apps/delivery reads.
  it('keeps the format apps/delivery reads', () => {
    expect(
      unseal(
        Buffer.alloc(32, 7),
        'v1:imP+jJazaD8GgSnv6BdCuGKPLoZM2DO5Psxx9jR7ursCPfH6JAzhj4jGDlPn0w==',
      ).toString(),
    ).toBe('whsec_from_the_api');
  });

  it('refuses another key, another context, and a change to any byte', () => {
    const sealed = seal(key, 'hunter2', 'here');
    expect(() => unseal(randomBytes(32), sealed, 'here')).toThrow();
    expect(() => unseal(key, sealed, 'there')).toThrow();
    expect(() => unseal(key, sealed)).toThrow();

    const bytes = Buffer.from(sealed.slice('v1:'.length), 'base64');
    for (const index of bytes.keys()) {
      const tampered = Buffer.from(bytes);
      tampered[index] ^= 1;
      expect(() =>
        unseal(key, `v1:${tampered.toString('base64')}`, 'here'),
      ).toThrow();
    }
  });

  it('refuses a value of another version', () => {
    const sealed = seal(key, 'hunter2');
    expect(() => unseal(key, sealed.replace('v1:', 'v2:'))).toThrow('v1:');
    expect(() => unseal(key, sealed.replace('v1:', ''))).toThrow('v1:');
  });

  it('refuses a value cut short', () => {
    const sealed = seal(key, 'hunter2');
    expect(() => unseal(key, sealed.slice(0, -8))).toThrow();
    expect(() => unseal(key, 'v1:')).toThrow();
  });
});
