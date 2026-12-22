import { fileURLToPath } from 'node:url';
import { Queue } from 'bullmq';
import { afterAll, describe, expect, it } from 'vitest';
import { integrationEnv, startProcess } from '@peepo/testkit';
import { DEFAULT_QUEUE_PREFIX, QUEUES } from '../src/queues.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const workerDir = fileURLToPath(new URL('..', import.meta.url));

afterAll(async () => {
  // The real entry point uses the default prefix; remove what it created in the test Redis DB.
  for (const name of [
    QUEUES.cleanup.name,
    QUEUES.watchRenew.name,
    QUEUES.syncSweep.name,
    QUEUES.mailboxSync.name,
    QUEUES.mailboxBackfill.name,
    QUEUES.emailProcess.name,
  ]) {
    const queue = new Queue(name, {
      connection: { url: redisUrl },
      prefix: DEFAULT_QUEUE_PREFIX,
    });
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

describe('worker process', () => {
  it('starts, registers its schedule, and shuts down cleanly on SIGTERM', async () => {
    const worker = startProcess(workerDir, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      GOOGLE_CLIENT_ID: 'local-dev-client',
      GOOGLE_CLIENT_SECRET: 'local-dev-secret',
      TOKEN_ENC_KEY_V1: 'ERERERERERERERERERERERERERERERERERERERERERE=',
    });
    try {
      await worker.waitForLog('"msg":"worker started"');
      worker.child.kill('SIGTERM');
      expect(await worker.exited).toBe(0);
      expect(worker.out()).toContain('"msg":"shutdown complete"');
      expect(worker.out()).toContain('"clean":true');
      // BullMQ warns on stderr if Redis may evict keys; our Redis must not.
      expect(worker.err()).not.toContain('Eviction policy');
    } finally {
      worker.child.kill('SIGKILL');
    }
  }, 30_000);

  it('refuses to start with invalid config, naming variables but never their values', async () => {
    const worker = startProcess(workerDir, {
      NODE_ENV: 'test',
      DATABASE_URL: 'mysql://admin:hunter2@db.internal/peepo',
    });
    expect(await worker.exited).toBe(1);
    expect(worker.err()).toContain('DATABASE_URL');
    expect(worker.err()).toContain('REDIS_URL: is required');
    expect(worker.err()).not.toContain('hunter2');
  }, 30_000);
});
