import { describe, expect, it } from 'vitest';
import { ConfigError, apiEnvSchema, loadEnv, workerEnvSchema } from '../src/index.ts';

const SECRET_DB = 'postgresql://user:sup3r-secret@db.internal:5432/peepo';

const validDev = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://peepo:peepo@localhost:5432/peepo',
  REDIS_URL: 'redis://localhost:6379',
  APP_ORIGIN: 'http://localhost:3000',
  COOKIE_SECURE: 'false',
};

function problemsOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
  throw new Error('expected ConfigError');
}

describe('api env', () => {
  it('parses a valid development environment with defaults', () => {
    const env = loadEnv(apiEnvSchema, validDev);
    expect(env.PORT).toBe(4000);
    expect(env.TRUST_PROXY_HOPS).toBe(0);
    expect(env.COOKIE_SECURE).toBe(false);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('parses "false" as false (not truthy-string coercion)', () => {
    expect(loadEnv(apiEnvSchema, { ...validDev, COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(
      false,
    );
    expect(loadEnv(apiEnvSchema, { ...validDev, COOKIE_SECURE: 'true' }).COOKIE_SECURE).toBe(true);
    expect(
      problemsOf(() => loadEnv(apiEnvSchema, { ...validDev, COOKIE_SECURE: 'yes' }))[0],
    ).toMatch(/^COOKIE_SECURE:/);
  });

  it('names every missing variable', () => {
    const problems = problemsOf(() => loadEnv(apiEnvSchema, { NODE_ENV: 'development' }));
    const names = problems.map((p) => p.split(':')[0]);
    expect(names).toEqual(
      expect.arrayContaining(['DATABASE_URL', 'REDIS_URL', 'APP_ORIGIN', 'COOKIE_SECURE']),
    );
  });

  it('treats empty strings as unset', () => {
    const problems = problemsOf(() => loadEnv(apiEnvSchema, { ...validDev, DATABASE_URL: '' }));
    expect(problems).toEqual(['DATABASE_URL: is required']);
  });

  it('never echoes values in error messages', () => {
    const err = (() => {
      try {
        loadEnv(apiEnvSchema, {
          ...validDev,
          DATABASE_URL: SECRET_DB.replace('postgresql', 'mysql'),
        });
      } catch (e) {
        return e as Error;
      }
      throw new Error('expected failure');
    })();
    expect(err.message).toContain('DATABASE_URL');
    expect(err.message).not.toContain('sup3r-secret');
  });

  it('rejects an APP_ORIGIN with a path or trailing slash', () => {
    for (const bad of ['http://localhost:3000/', 'https://app.example.com/app']) {
      expect(problemsOf(() => loadEnv(apiEnvSchema, { ...validDev, APP_ORIGIN: bad }))[0]).toMatch(
        /^APP_ORIGIN: must be an origin/,
      );
    }
  });

  it('rejects TRUST_PROXY_HOPS that is not a small integer (e.g. "true")', () => {
    for (const bad of ['true', '-1', '1.5', '99']) {
      expect(
        problemsOf(() => loadEnv(apiEnvSchema, { ...validDev, TRUST_PROXY_HOPS: bad }))[0],
      ).toMatch(/^TRUST_PROXY_HOPS:/);
    }
  });

  describe('production guards', () => {
    const prod = {
      ...validDev,
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://app.example.com',
      COOKIE_SECURE: 'true',
    };

    it('accepts a secure production config', () => {
      expect(loadEnv(apiEnvSchema, prod).COOKIE_SECURE).toBe(true);
    });

    it('refuses COOKIE_SECURE=false in production', () => {
      expect(problemsOf(() => loadEnv(apiEnvSchema, { ...prod, COOKIE_SECURE: 'false' }))).toEqual([
        'COOKIE_SECURE: must be true in production',
      ]);
    });

    it('refuses a plain-http APP_ORIGIN in production', () => {
      expect(
        problemsOf(() => loadEnv(apiEnvSchema, { ...prod, APP_ORIGIN: 'http://app.example.com' })),
      ).toEqual(['APP_ORIGIN: must use https in production']);
    });
  });
});

describe('worker env', () => {
  it('needs only the shared variables', () => {
    const env = loadEnv(workerEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: validDev.DATABASE_URL,
      REDIS_URL: 'rediss://cache.internal:6380',
    });
    expect(env.REDIS_URL).toBe('rediss://cache.internal:6380');
  });
});
