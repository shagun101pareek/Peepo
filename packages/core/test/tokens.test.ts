import { describe, expect, it } from 'vitest';
import {
  MAX_TOKEN_CHARS,
  TOKEN_IV_BYTES,
  TOKEN_TAG_BYTES,
  TokenCryptoError,
  createTokenKeyring,
  decryptToken,
  encryptToken,
  reencryptToken,
} from '../src/index.ts';

const PLAINTEXT = '1//super-secret-refresh-token';
const AAD = '019b0000-0000-7000-8000-000000000001';

function keyOf(byte: number): string {
  return Buffer.alloc(32, byte).toString('base64');
}

function ring(currentVersion: number, v2?: string) {
  return createTokenKeyring({ currentVersion, v1: keyOf(0x11), v2 });
}

function reasonOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof TokenCryptoError) {
      expect(e.message).toBe('Token encryption failed');
      expect(e.message).not.toContain(PLAINTEXT);
      return e.reason;
    }
    throw e;
  }
  throw new Error('expected TokenCryptoError');
}

describe('token encryption', () => {
  it('round-trips a token bound to the mailbox id', () => {
    const keys = ring(1);
    const encrypted = encryptToken(PLAINTEXT, AAD, keys);
    expect(encrypted.keyVersion).toBe(1);
    expect(encrypted.ciphertext.length).toBeGreaterThan(TOKEN_IV_BYTES + TOKEN_TAG_BYTES);
    expect(decryptToken(encrypted.ciphertext, encrypted.keyVersion, AAD, keys)).toBe(PLAINTEXT);
    expect(encrypted.ciphertext.toString('utf8')).not.toContain(PLAINTEXT);
  });

  it('uses a fresh iv each time', () => {
    const keys = ring(1);
    const a = encryptToken(PLAINTEXT, AAD, keys);
    const b = encryptToken(PLAINTEXT, AAD, keys);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it('fails authentication when the blob, the key, or the mailbox id changes', () => {
    const keys = ring(1);
    const { ciphertext, keyVersion } = encryptToken(PLAINTEXT, AAD, keys);
    for (const index of [0, TOKEN_IV_BYTES, TOKEN_IV_BYTES + TOKEN_TAG_BYTES]) {
      const tampered = Buffer.from(ciphertext);
      tampered[index] = (tampered[index] ?? 0) ^ 0xff;
      expect(reasonOf(() => decryptToken(tampered, keyVersion, AAD, keys))).toBe(
        'authentication-failed',
      );
    }
    const otherKey = createTokenKeyring({ currentVersion: 1, v1: keyOf(0x99) });
    expect(reasonOf(() => decryptToken(ciphertext, keyVersion, AAD, otherKey))).toBe(
      'authentication-failed',
    );
    expect(reasonOf(() => decryptToken(ciphertext, keyVersion, `${AAD}-other`, keys))).toBe(
      'authentication-failed',
    );
  });

  it('refuses an unknown key version, an empty token, a missing mailbox id, and an oversized token', () => {
    const keys = ring(1);
    const { ciphertext } = encryptToken(PLAINTEXT, AAD, keys);
    expect(reasonOf(() => decryptToken(ciphertext, 2, AAD, keys))).toBe('unknown-key-version');
    expect(reasonOf(() => encryptToken('', AAD, keys))).toBe('empty-plaintext');
    expect(reasonOf(() => encryptToken(PLAINTEXT, '', keys))).toBe('missing-aad');
    expect(reasonOf(() => encryptToken('x'.repeat(MAX_TOKEN_CHARS + 1), AAD, keys))).toBe(
      'malformed',
    );
    expect(reasonOf(() => decryptToken(Buffer.alloc(8), 1, AAD, keys))).toBe('malformed');
  });

  it('rejects a missing, malformed, all-zero, or unselected key', () => {
    expect(reasonOf(() => createTokenKeyring({ currentVersion: 1, v1: 'not-a-key' }))).toBe(
      'malformed',
    );
    expect(reasonOf(() => createTokenKeyring({ currentVersion: 1, v1: keyOf(0) }))).toBe(
      'weak-key',
    );
    expect(reasonOf(() => createTokenKeyring({ currentVersion: 2, v1: keyOf(0x11) }))).toBe(
      'unknown-key-version',
    );
  });

  it('re-encrypts under the current key and still opens the previous blob', () => {
    const v1 = ring(1, keyOf(0x22));
    const v2 = ring(2, keyOf(0x22));
    const original = encryptToken(PLAINTEXT, AAD, v1);
    const rotated = reencryptToken(original.ciphertext, original.keyVersion, AAD, v2);
    expect(rotated.keyVersion).toBe(2);
    expect(decryptToken(rotated.ciphertext, 2, AAD, v2)).toBe(PLAINTEXT);
    expect(decryptToken(original.ciphertext, 1, AAD, v2)).toBe(PLAINTEXT);
    expect(reasonOf(() => decryptToken(rotated.ciphertext, 1, AAD, v2))).toBe(
      'authentication-failed',
    );
  });
});
