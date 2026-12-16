import { describe, expect, it } from 'vitest';
import { generateSessionToken, hashSessionToken } from '../src/index.ts';

describe('session tokens', () => {
  it('generates a cookie-safe token and stores only its sha256', () => {
    const tokens = new Set<string>();
    const hashes = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const token = generateSessionToken();
      tokens.add(token);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const hash = hashSessionToken(token);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash).not.toBe(token);
      hashes.add(hash!);
    }
    expect(tokens.size).toBe(20);
    expect(hashes.size).toBe(20);
  });

  it('hashes the same token to the same value', () => {
    const token = generateSessionToken();
    expect(hashSessionToken(token)).toBe(hashSessionToken(token));
  });

  it('rejects anything that is not a token this process would issue', () => {
    expect(hashSessionToken('')).toBeNull();
    expect(hashSessionToken('short')).toBeNull();
    expect(hashSessionToken(`${'a'.repeat(42)}+`)).toBeNull();
    expect(hashSessionToken('a'.repeat(44))).toBeNull();
    expect(hashSessionToken(`${generateSessionToken()}extra`)).toBeNull();
  });
});
