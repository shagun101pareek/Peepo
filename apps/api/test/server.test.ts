import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { KEEP_ALIVE_TIMEOUT_MS, closeServer, listen } from '../src/server.ts';

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ port, path, host: '127.0.0.1' }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('HTTP server lifecycle', () => {
  it('sets keep-alive longer than upstream proxies', async () => {
    const server = await listen((_req, res) => res.end(), 0, '127.0.0.1');
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
    expect(server.headersTimeout).toBeGreaterThan(KEEP_ALIVE_TIMEOUT_MS);
    await closeServer(server);
  });

  it('finishes in-flight requests and refuses new connections on close', async () => {
    const server = await listen(
      (_req, res) => {
        setTimeout(() => res.end('done'), 200);
      },
      0,
      '127.0.0.1',
    );
    const { port } = server.address() as AddressInfo;

    const inFlight = get(port, '/slow');
    await new Promise((r) => setTimeout(r, 50)); // request is now being handled
    const closed = closeServer(server);

    await expect(get(port, '/late')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await expect(inFlight).resolves.toEqual({ status: 200, body: 'done' });
    await closed;
  });

  it('force-closes a stuck request after the grace period', async () => {
    const server = await listen(() => undefined /* never responds */, 0, '127.0.0.1');
    const { port } = server.address() as AddressInfo;
    const stuck = get(port, '/stuck');
    await new Promise((r) => setTimeout(r, 50));
    const started = Date.now();
    await closeServer(server, 100);
    expect(Date.now() - started).toBeLessThan(1_000);
    await expect(stuck).rejects.toThrow(/socket hang up|ECONNRESET/);
  });
});
