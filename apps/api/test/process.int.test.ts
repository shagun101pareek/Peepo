import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { freePort, integrationEnv, startProcess } from './support.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const apiDir = fileURLToPath(new URL('..', import.meta.url));
const startApi = (env: Record<string, string>) => startProcess(apiDir, env);

describe('api process', () => {
  it('starts, reports ready, and shuts down cleanly on SIGTERM', async () => {
    const port = await freePort();
    const api = startApi({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      APP_ORIGIN: 'http://localhost:3000',
      COOKIE_SECURE: 'false',
      PORT: String(port),
    });
    try {
      await api.waitForLog('"msg":"api listening"');
      let ready = 0;
      for (let i = 0; i < 50 && ready !== 200; i++) {
        ready = (await fetch(`http://127.0.0.1:${String(port)}/health/ready`)).status;
        if (ready !== 200) await new Promise((r) => setTimeout(r, 100));
      }
      expect(ready).toBe(200);

      api.child.kill('SIGTERM');
      expect(await api.exited).toBe(0);
      expect(api.out()).toContain('"msg":"shutdown complete"');
      expect(api.out()).toContain('"clean":true');
      await expect(fetch(`http://127.0.0.1:${String(port)}/health/live`)).rejects.toThrow();
    } finally {
      api.child.kill('SIGKILL');
    }
  }, 30_000);

  it('refuses to start with invalid config, naming variables but never their values', async () => {
    const api = startApi({
      NODE_ENV: 'production',
      DATABASE_URL: 'mysql://admin:hunter2@db.internal/peepo',
      REDIS_URL: redisUrl,
      APP_ORIGIN: 'http://insecure.example.com',
      COOKIE_SECURE: 'false',
    });
    expect(await api.exited).toBe(1);
    expect(api.err()).toContain('DATABASE_URL');
    expect(api.err()).toContain('COOKIE_SECURE: must be true in production');
    expect(api.err()).toContain('APP_ORIGIN: must use https in production');
    expect(api.err()).not.toContain('hunter2');
  }, 30_000);
});
