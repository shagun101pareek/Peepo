import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM for OAuth tokens at rest (ARCHITECTURE.md §3).
 *
 * The blob layout is `iv (12) || tag (16) || ciphertext`. The key version is NOT inside the
 * blob; the mailbox row stores `tokenKeyVersion`, so a row can be decrypted with the key it was
 * written under while new rows use a later key.
 *
 * Additional authenticated data is the mailbox id. A ciphertext copied onto another row fails
 * authentication, because the id is covered by the tag and is not stored in the blob.
 */

export const TOKEN_IV_BYTES = 12;
export const TOKEN_TAG_BYTES = 16;
/** Refresh tokens are a few hundred characters. Anything larger is rejected before it is encrypted. */
export const MAX_TOKEN_CHARS = 8192;

const KEY_BYTES = 32;
/** 32 bytes in standard base64 is 43 payload characters and one `=` of padding. */
const KEY_B64 = /^[A-Za-z0-9+/]{43}=$/;

export type TokenCryptoReason =
  | 'malformed'
  | 'authentication-failed'
  | 'unknown-key-version'
  | 'empty-plaintext'
  | 'missing-aad'
  | 'weak-key';

/** Failure of encrypt or decrypt. The message is fixed so it cannot contain a token or a key. */
export class TokenCryptoError extends Error {
  readonly reason: TokenCryptoReason;
  constructor(reason: TokenCryptoReason) {
    super('Token encryption failed');
    this.name = 'TokenCryptoError';
    this.reason = reason;
  }
}

/** 32-byte key as standard base64, or `undefined` when `value` is not that encoding. */
export function parseKeyMaterial(value: string): Buffer | undefined {
  if (!KEY_B64.test(value)) return undefined;
  const key = Buffer.from(value, 'base64');
  return key.length === KEY_BYTES ? key : undefined;
}

export function isZeroKey(key: Buffer): boolean {
  return key.length === KEY_BYTES && key.every((byte) => byte === 0);
}

export interface TokenKeyring {
  readonly currentVersion: number;
  readonly keys: ReadonlyMap<number, Buffer>;
}

/**
 * Keys are the base64 env values. Version 1 is required. Version 2 is optional and is the
 * rotation slot: encryption uses `currentVersion`, decryption uses the version stored on the row.
 */
export function createTokenKeyring(input: {
  currentVersion: number;
  v1: string;
  v2?: string;
}): TokenKeyring {
  const keys = new Map<number, Buffer>([[1, loadKey(input.v1)]]);
  if (input.v2 !== undefined) keys.set(2, loadKey(input.v2));
  if (!keys.has(input.currentVersion)) throw new TokenCryptoError('unknown-key-version');
  return { currentVersion: input.currentVersion, keys };
}

function loadKey(value: string): Buffer {
  const key = parseKeyMaterial(value);
  if (key === undefined) throw new TokenCryptoError('malformed');
  if (isZeroKey(key)) throw new TokenCryptoError('weak-key');
  return key;
}

export interface EncryptedToken {
  keyVersion: number;
  /** `iv || tag || ciphertext`. Safe to store; it does not contain the key. */
  ciphertext: Buffer;
}

export function encryptToken(plaintext: string, aad: string, keys: TokenKeyring): EncryptedToken {
  if (plaintext.length === 0) throw new TokenCryptoError('empty-plaintext');
  if (plaintext.length > MAX_TOKEN_CHARS) throw new TokenCryptoError('malformed');
  if (aad.length === 0) throw new TokenCryptoError('missing-aad');
  const key = keyFor(keys, keys.currentVersion);
  const iv = randomBytes(TOKEN_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key), iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { keyVersion: keys.currentVersion, ciphertext: Buffer.concat([iv, tag, encrypted]) };
}

export function decryptToken(
  blob: Buffer,
  keyVersion: number,
  aad: string,
  keys: TokenKeyring,
): string {
  if (aad.length === 0) throw new TokenCryptoError('missing-aad');
  if (blob.length < TOKEN_IV_BYTES + TOKEN_TAG_BYTES + 1) throw new TokenCryptoError('malformed');
  const key = keyFor(keys, keyVersion);
  const iv = blob.subarray(0, TOKEN_IV_BYTES);
  const tag = blob.subarray(TOKEN_IV_BYTES, TOKEN_IV_BYTES + TOKEN_TAG_BYTES);
  const data = blob.subarray(TOKEN_IV_BYTES + TOKEN_TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key), iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new TokenCryptoError('authentication-failed');
  }
}

/** Decrypt with the row's key version and encrypt with the keyring's current key. */
export function reencryptToken(
  blob: Buffer,
  keyVersion: number,
  aad: string,
  keys: TokenKeyring,
): EncryptedToken {
  return encryptToken(decryptToken(blob, keyVersion, aad, keys), aad, keys);
}

function keyFor(keys: TokenKeyring, version: number): Buffer {
  const key = keys.keys.get(version);
  if (key === undefined) throw new TokenCryptoError('unknown-key-version');
  return key;
}
