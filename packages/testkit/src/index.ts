import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createLogger, type Logger } from '@peepo/core';

/** A real logger whose output is captured for assertions. */
export function captureLogger(service = 'test'): { logger: Logger; output: () => string } {
  const chunks: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  return {
    logger: createLogger({ level: 'trace', service, destination }),
    output: () => chunks.join(''),
  };
}

/**
 * Connection URLs for integration tests, from TEST_DATABASE_URL / TEST_REDIS_URL (the repo-root
 * .env locally, service containers in CI). Missing values fail the run loudly: integration tests
 * are never silently skipped.
 */
export function integrationEnv(): { databaseUrl: string; redisUrl: string } {
  const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const databaseUrl = process.env['TEST_DATABASE_URL'];
  const redisUrl = process.env['TEST_REDIS_URL'];
  if (!databaseUrl || !redisUrl) {
    throw new Error(
      'Integration tests need TEST_DATABASE_URL and TEST_REDIS_URL (see .env.example)',
    );
  }
  return { databaseUrl, redisUrl };
}

/** A TCP port that is free right now. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Polls `check` until it returns true, or throws after `ms`. */
export async function waitFor(check: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error(`condition not met within ${String(ms)}ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * A TCP proxy in front of a real service. `stop()` closes the listener and destroys every
 * open connection, which is what a client sees when the service goes down.
 */
export async function tcpProxy(targetUrl: string) {
  const target = new URL(targetUrl);
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
      s.on('error', () => s.destroy());
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const proxied = new URL(targetUrl);
  proxied.hostname = '127.0.0.1';
  proxied.port = String(port);
  return {
    url: proxied.toString(),
    stop: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * Runs an app's real entry point (src/main.ts) as a child process, as `pnpm dev` does, with a
 * clean environment: only the variables given, plus PATH.
 */
export function startProcess(appDir: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: appDir,
    env: { PATH: process.env['PATH'] ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
  child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
  const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
  return {
    child,
    exited,
    out: () => stdout,
    err: () => stderr,
    waitForLog: (text: string, ms = 15_000) =>
      waitFor(() => stdout.includes(text), ms).catch(() => {
        throw new Error(`timed out waiting for "${text}". stdout:\n${stdout}\nstderr:\n${stderr}`);
      }),
  };
}
