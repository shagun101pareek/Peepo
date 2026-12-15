import { describe, expect, it } from 'vitest';
import {
  SESSION_MAX_AGE_MS,
  assertCookieCompliant,
  cookieName,
  oauthStateCookie,
  sessionCookie,
} from '../src/index.ts';

describe('cookie settings (D2)', () => {
  it('production session cookie satisfies every __Host- requirement', () => {
    const { name, options } = sessionCookie(true);
    expect(name).toBe('__Host-peepo_session');
    expect(options).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_MS,
    });
    expect(options).not.toHaveProperty('domain');
    expect(() => assertCookieCompliant(name, { ...options })).not.toThrow();
  });

  it('dev cookies drop the prefix and Secure, nothing else', () => {
    const { name, options } = sessionCookie(false);
    expect(name).toBe('peepo_session');
    expect(options.secure).toBe(false);
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('lax');
    expect(() => assertCookieCompliant(name, { ...options })).not.toThrow();
  });

  it('OAuth state cookie is short-lived, signed and compliant', () => {
    const { name, options } = oauthStateCookie(true);
    expect(name).toBe('__Host-peepo_oauth');
    expect(options.maxAge).toBe(10 * 60 * 1000);
    expect(options.signed).toBe(true);
    expect(() => assertCookieCompliant(name, { ...options })).not.toThrow();
  });

  it('rejects anything a browser would refuse or that weakens the rules', () => {
    const ok = sessionCookie(true).options;
    const name = cookieName('x', true);
    expect(() => assertCookieCompliant(name, { ...ok, domain: 'example.com' })).toThrow(/Domain/);
    expect(() => assertCookieCompliant(name, { ...ok, secure: false })).toThrow(/Secure/);
    expect(() => assertCookieCompliant(name, { ...ok, path: '/api' })).toThrow(/Path/);
    expect(() => assertCookieCompliant(name, { ...ok, httpOnly: false })).toThrow(/HttpOnly/);
    expect(() => assertCookieCompliant(name, { ...ok, sameSite: 'none' })).toThrow(/SameSite/);
    expect(() => assertCookieCompliant('peepo_session', { ...ok })).toThrow(/__Host-/);
  });
});
