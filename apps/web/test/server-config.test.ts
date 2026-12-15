import { describe, expect, it } from 'vitest';
import { apiOrigin, contentSecurityPolicy, securityHeaders } from '../config/server-config.ts';

describe('API_ORIGIN (rewrite target)', () => {
  it('accepts an https origin, or a plain-http loopback origin', () => {
    expect(apiOrigin('https://api.example.com')).toBe('https://api.example.com');
    expect(apiOrigin('http://localhost:4000')).toBe('http://localhost:4000');
    expect(apiOrigin('http://127.0.0.1:4000')).toBe('http://127.0.0.1:4000');
    expect(apiOrigin('http://[::1]:4000')).toBe('http://[::1]:4000');
  });

  it('fails loudly when missing, malformed, or not a bare origin', () => {
    expect(() => apiOrigin(undefined)).toThrow(/required/);
    expect(() => apiOrigin('')).toThrow(/required/);
    expect(() => apiOrigin('localhost:4000')).toThrow();
    expect(() => apiOrigin('http://localhost:4000/')).toThrow(/origin/);
    expect(() => apiOrigin('https://api.example.com/api')).toThrow(/origin/);
  });

  it('requires https for any non-loopback API, whatever NODE_ENV says', () => {
    expect(() => apiOrigin('http://api.example.com')).toThrow(/https/);
    expect(() => apiOrigin('http://peepo-api.up.railway.app')).toThrow(/https/);
    expect(() => apiOrigin('http://localhost.evil.example')).toThrow(/https/);
  });
});

describe('security headers', () => {
  const get = (dev: boolean, key: string) => securityHeaders(dev).find((h) => h.key === key)?.value;

  it('forbids framing and sniffing, and limits referrers', () => {
    for (const dev of [true, false]) {
      expect(contentSecurityPolicy(dev)).toContain("frame-ancestors 'none'");
      expect(contentSecurityPolicy(dev)).toContain("object-src 'none'");
      expect(get(dev, 'X-Frame-Options')).toBe('DENY');
      expect(get(dev, 'X-Content-Type-Options')).toBe('nosniff');
      expect(get(dev, 'Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    }
  });

  it('allows connections only to its own origin, so the browser cannot call the API directly', () => {
    expect(contentSecurityPolicy(false)).toContain("connect-src 'self';");
  });

  it('keeps development relaxations out of production', () => {
    const prod = contentSecurityPolicy(false);
    expect(prod).not.toContain('unsafe-eval');
    expect(prod).not.toContain('ws:');
    expect(prod).toContain('upgrade-insecure-requests');
    expect(get(false, 'Strict-Transport-Security')).toBe('max-age=63072000');
    expect(get(true, 'Strict-Transport-Security')).toBeUndefined();
  });
});
