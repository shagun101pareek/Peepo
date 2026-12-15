import { createServer, type RequestListener, type Server, type ServerResponse } from 'node:http';

/**
 * Longer than the idle timeout of the proxies in front of us, so a proxy never reuses a
 * connection that Node is closing at the same moment (which surfaces as a sporadic 502).
 */
export const KEEP_ALIVE_TIMEOUT_MS = 65_000;

/** Responses that have not finished yet, per server, so closeServer can end their keep-alive. */
const openResponses = new WeakMap<Server, Set<ServerResponse>>();

export function listen(handler: RequestListener, port: number, host?: string): Promise<Server> {
  const server = createServer(handler);
  const responses = new Set<ServerResponse>();
  openResponses.set(server, responses);
  server.on('request', (_req, res: ServerResponse) => {
    responses.add(res);
    res.on('close', () => responses.delete(res));
  });
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = KEEP_ALIVE_TIMEOUT_MS + 1_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

/**
 * Stops accepting connections and resolves once in-flight requests have finished.
 * Idle keep-alive connections are closed at once. In-flight responses are sent with
 * `Connection: close`, so their sockets close when they finish instead of idling for the
 * keep-alive timeout. Connections still busy after `graceMs` are closed forcibly, so a stuck
 * request cannot block shutdown indefinitely.
 */
export function closeServer(server: Server, graceMs = 10_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const force = setTimeout(() => {
      server.closeAllConnections();
    }, graceMs);
    force.unref();
    server.close((err) => {
      clearTimeout(force);
      if (err) reject(err);
      else resolve();
    });
    server.closeIdleConnections();
    for (const res of openResponses.get(server) ?? []) {
      if (!res.headersSent) res.setHeader('Connection', 'close');
    }
  });
}
