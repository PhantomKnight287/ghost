import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1:';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** A 256-bit key from its base64 form, or undefined when `value` is not one. */
export function aesKey(value: string | undefined) {
  const key = value ? Buffer.from(value, 'base64') : undefined;
  return key?.length === 32 ? key : undefined;
}

/** `v1:` + base64(nonce || ciphertext || tag), which apps/delivery also reads. `context` is authenticated but not stored, so only the same `context` unseals the result. */
export function seal(key: Buffer, plaintext: string | Buffer, context = '') {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  cipher.setAAD(Buffer.from(context));
  const sealed = Buffer.concat([
    nonce,
    cipher.update(Buffer.from(plaintext)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${VERSION}${sealed.toString('base64')}`;
}

/** Throws unless `sealed` is what `seal` returned for this key and `context`. */
export function unseal(key: Buffer, sealed: string, context = '') {
  if (!sealed.startsWith(VERSION))
    throw new Error(`An encrypted value must start with ${VERSION}`);
  const data = Buffer.from(sealed.slice(VERSION.length), 'base64');
  const decipher = createDecipheriv(
    ALGORITHM,
    key,
    data.subarray(0, NONCE_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(-TAG_BYTES));
  return Buffer.concat([
    decipher.update(data.subarray(NONCE_BYTES, -TAG_BYTES)),
    decipher.final(),
  ]);
}
