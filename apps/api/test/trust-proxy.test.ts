import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { configureTrustProxy } from '../src/app.ts';

/**
 * The real configureTrustProxy() applied to an Express app that echoes what Express derives
 * from forwarded headers. Supertest connects over loopback, so the socket peer plays the
 * nearest proxy.
 */
function echoApp(hops: number) {
  const app = express();
  configureTrustProxy(app, hops);
  app.get('/', (req, res) => {
    res.json({ ip: req.ip, protocol: req.protocol, secure: req.secure });
  });
  return app;
}

describe('trust proxy (TRUST_PROXY_HOPS)', () => {
  it('with 0 hops, ignores X-Forwarded-* entirely', async () => {
    const res = await request(echoApp(0))
      .get('/')
      .set('X-Forwarded-For', '6.6.6.6')
      .set('X-Forwarded-Proto', 'https');
    expect(res.body.ip).not.toBe('6.6.6.6');
    expect(res.body.ip).toMatch(/127\.0\.0\.1|::1/);
    expect(res.body.protocol).toBe('http');
  });

  it('with 1 hop, takes the entry our proxy appended, not a spoofed left-most one', async () => {
    // A client sends "6.6.6.6"; the proxy appends the real client address.
    const res = await request(echoApp(1))
      .get('/')
      .set('X-Forwarded-For', '6.6.6.6, 203.0.113.7')
      .set('X-Forwarded-Proto', 'https');
    expect(res.body.ip).toBe('203.0.113.7');
    expect(res.body.secure).toBe(true);
  });

  it('with 2 hops, skips exactly two proxies', async () => {
    const res = await request(echoApp(2))
      .get('/')
      .set('X-Forwarded-For', '6.6.6.6, 203.0.113.7, 10.0.0.2');
    expect(res.body.ip).toBe('203.0.113.7');
  });
});
