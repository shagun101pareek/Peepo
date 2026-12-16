import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  OAuthStateError,
  codeChallengeS256,
  issueOAuthState,
  oauthStatesMatch,
  openOAuthState,
  sealOAuthState,
} from '../src/index.ts';

const secret = Buffer.alloc(32, 0x44);
const now = 1_700_000_000_000;
const userId = '019b0000-0000-7000-8000-00000000000a';

function reasonOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof OAuthStateError) {
      expect(e.message).toBe('OAuth state rejected');
      return e.reason;
    }
    throw e;
  }
  throw new Error('expected OAuthStateError');
}

describe('OAuth state', () => {
  it('uses the RFC 7636 S256 vector', () => {
    // RFC 7636 appendix B.
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(codeChallengeS256(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('seals a login transaction the callback can open', () => {
    const issued = issueOAuthState({ purpose: 'login' }, secret, now);
    expect(issued.state).not.toBe(issued.codeVerifier);
    expect(issued.codeChallenge).toBe(codeChallengeS256(issued.codeVerifier));
    expect(issued.sealed).not.toContain(issued.codeVerifier);
    expect(issued.sealed).not.toContain('codeVerifier');
    const opened = openOAuthState(issued.sealed, secret, { purpose: 'login' }, now);
    expect(opened).toEqual({
      purpose: 'login',
      state: issued.state,
      codeVerifier: issued.codeVerifier,
    });
    expect(oauthStatesMatch(opened.state, issued.state)).toBe(true);
  });

  it('binds a Gmail transaction to the signed-in user', () => {
    const issued = issueOAuthState({ purpose: 'gmail', userId }, secret, now);
    const opened = openOAuthState(issued.sealed, secret, { purpose: 'gmail', userId }, now);
    expect(opened).toMatchObject({ purpose: 'gmail', userId, state: issued.state });
    expect(
      reasonOf(() =>
        openOAuthState(issued.sealed, secret, { purpose: 'gmail', userId: randomUUID() }, now),
      ),
    ).toBe('user');
    expect(reasonOf(() => openOAuthState(issued.sealed, secret, { purpose: 'login' }, now))).toBe(
      'purpose',
    );
  });

  it('rejects a login cookie presented to the Gmail callback', () => {
    const issued = issueOAuthState({ purpose: 'login' }, secret, now);
    expect(
      reasonOf(() => openOAuthState(issued.sealed, secret, { purpose: 'gmail', userId }, now)),
    ).toBe('purpose');
  });

  it('rejects a bad signature, the wrong key, expiry, and a malformed cookie', () => {
    const issued = issueOAuthState({ purpose: 'login' }, secret, now);
    const flipped = `${issued.sealed[0] === 'A' ? 'B' : 'A'}${issued.sealed.slice(1)}`;
    expect(reasonOf(() => openOAuthState(flipped, secret, { purpose: 'login' }, now))).toBe(
      'bad-signature',
    );
    expect(
      reasonOf(() =>
        openOAuthState(issued.sealed, Buffer.alloc(32, 0x55), { purpose: 'login' }, now),
      ),
    ).toBe('bad-signature');

    const expired = sealOAuthState(
      {
        v: 1,
        purpose: 'login',
        state: issued.state,
        codeVerifier: issued.codeVerifier,
        exp: now,
      },
      secret,
    );
    expect(reasonOf(() => openOAuthState(expired, secret, { purpose: 'login' }, now))).toBe(
      'expired',
    );
    expect(openOAuthState(expired, secret, { purpose: 'login' }, now - 1).purpose).toBe('login');

    for (const bad of ['', 'nope', 'a.b.c', `${'a'.repeat(5000)}.${'b'.repeat(43)}`]) {
      expect(reasonOf(() => openOAuthState(bad, secret, { purpose: 'login' }, now))).toBe(
        'malformed',
      );
    }
    expect(
      reasonOf(() => openOAuthState(issued.sealed, Buffer.alloc(32, 0), { purpose: 'login' })),
    ).toBe('malformed');
  });

  it('rejects a state value that was not issued', () => {
    expect(oauthStatesMatch('abc', 'abc')).toBe(true);
    expect(oauthStatesMatch('abc', 'abd')).toBe(false);
    expect(oauthStatesMatch('abc', 'abcd')).toBe(false);
    expect(oauthStatesMatch('abc', 'a'.repeat(10_000))).toBe(false);
    expect(oauthStatesMatch('', 'a')).toBe(false);
  });

  it('refuses to seal a payload that the opener would not accept', () => {
    expect(
      reasonOf(() =>
        sealOAuthState(
          {
            v: 1,
            purpose: 'gmail',
            state: 'short',
            codeVerifier: 'also-short',
            exp: now + 1000,
            userId,
          },
          secret,
        ),
      ),
    ).toBe('malformed');
  });
});
