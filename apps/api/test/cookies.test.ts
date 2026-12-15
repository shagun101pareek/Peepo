import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { assertCookieCompliant, sessionCookie } from '@peepo/core';

/**
 * The D2 cookie settings, serialized by Express's real res.cookie, as the browser will see them.
 * (packages/core tests the option objects; this checks the resulting Set-Cookie header.)
 */
async function setCookieHeader(secure: boolean): Promise<string> {
  const { name, options } = sessionCookie(secure);
  assertCookieCompliant(name, { ...options });
  const app = express();
  app.get('/', (_req, res) => {
    res.cookie(name, 'opaque-token', options).end();
  });
  const res = await request(app).get('/');
  const header = res.headers['set-cookie'];
  if (!Array.isArray(header) || header.length !== 1) throw new Error('expected one cookie');
  return header[0]!;
}

function attributes(header: string) {
  const [pair, ...attrs] = header.split(';').map((p) => p.trim());
  return { pair, attrs: attrs.map((a) => a.split('=')[0]!.toLowerCase()), raw: attrs };
}

describe('session cookie as sent to the browser (D2)', () => {
  it('production: __Host- prefix, Secure, HttpOnly, SameSite=Lax, Path=/, no Domain', async () => {
    const { pair, attrs, raw } = attributes(await setCookieHeader(true));
    expect(pair).toBe('__Host-peepo_session=opaque-token');
    expect(attrs).toEqual(
      expect.arrayContaining(['secure', 'httponly', 'samesite', 'path', 'max-age']),
    );
    expect(raw).toContain('Path=/');
    expect(raw).toContain('SameSite=Lax');
    expect(raw).toContain(`Max-Age=${String(30 * 24 * 60 * 60)}`);
    expect(attrs).not.toContain('domain');
  });

  it('development: no prefix and no Secure, otherwise identical', async () => {
    const { pair, attrs, raw } = attributes(await setCookieHeader(false));
    expect(pair).toBe('peepo_session=opaque-token');
    expect(attrs).not.toContain('secure');
    expect(attrs).not.toContain('domain');
    expect(attrs).toContain('httponly');
    expect(raw).toContain('SameSite=Lax');
    expect(raw).toContain('Path=/');
  });
});
