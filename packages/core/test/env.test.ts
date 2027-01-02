import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEV_GOOGLE_CLIENT_ID,
  DEV_GOOGLE_CLIENT_SECRET,
  DEV_OAUTH_COOKIE_SECRET,
  DEV_TOKEN_ENC_KEY_V1,
  apiEnvSchema,
  loadEnv,
  workerEnvSchema,
} from '../src/index.ts';

const SECRET_DB = 'postgresql://user:sup3r-secret@db.internal:5432/peepo';

/** 32 identical bytes, standard base64. Low entropy, and not one of the published placeholders. */
function keyOf(byte: number): string {
  return Buffer.alloc(32, byte).toString('base64');
}

const validDev = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://peepo:peepo@localhost:5432/peepo',
  REDIS_URL: 'redis://localhost:6379',
  APP_ORIGIN: 'http://localhost:3000',
  COOKIE_SECURE: 'false',
  GOOGLE_CLIENT_ID: DEV_GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: DEV_GOOGLE_CLIENT_SECRET,
  TOKEN_ENC_KEY_V1: DEV_TOKEN_ENC_KEY_V1,
  OAUTH_COOKIE_SECRET: DEV_OAUTH_COOKIE_SECRET,
};

const productionSecrets = {
  TOKEN_ENC_KEY_V1: keyOf(0x33),
  OAUTH_COOKIE_SECRET: keyOf(0x44),
  GOOGLE_CLIENT_ID: 'prod-client-id',
  GOOGLE_CLIENT_SECRET: 'prod-client-secret',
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
    expect(env.TOKEN_ENC_CURRENT_VERSION).toBe(1);
    expect(env.TOKEN_ENC_KEY_V2).toBeUndefined();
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
      expect.arrayContaining([
        'DATABASE_URL',
        'REDIS_URL',
        'APP_ORIGIN',
        'COOKIE_SECURE',
        'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET',
        'TOKEN_ENC_KEY_V1',
        'OAUTH_COOKIE_SECRET',
      ]),
    );
    expect(names).not.toContain('TOKEN_ENC_KEY_V2');
    expect(names).not.toContain('TOKEN_ENC_CURRENT_VERSION');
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

  describe('auth material', () => {
    it('rejects a key that is not 32 bytes of standard base64, without echoing it', () => {
      const problems = problemsOf(() =>
        loadEnv(apiEnvSchema, { ...validDev, TOKEN_ENC_KEY_V1: 'not-a-key-SUPERSECRETVALUE' }),
      );
      expect(problems).toEqual(['TOKEN_ENC_KEY_V1: must be 32 bytes, standard base64']);
      expect(problems.join('\n')).not.toContain('SUPERSECRETVALUE');
    });

    it('rejects the all-zero key', () => {
      expect(
        problemsOf(() => loadEnv(apiEnvSchema, { ...validDev, OAUTH_COOKIE_SECRET: keyOf(0) })),
      ).toEqual(['OAUTH_COOKIE_SECRET: must not be an all-zero key']);
    });

    it('requires the two encryption and cookie keys to differ', () => {
      expect(
        problemsOf(() =>
          loadEnv(apiEnvSchema, { ...validDev, OAUTH_COOKIE_SECRET: DEV_TOKEN_ENC_KEY_V1 }),
        ),
      ).toEqual(['OAUTH_COOKIE_SECRET: must differ from TOKEN_ENC_KEY_V1']);
    });

    it('requires version 2 when it is the current key, and a distinct value', () => {
      expect(
        problemsOf(() => loadEnv(apiEnvSchema, { ...validDev, TOKEN_ENC_CURRENT_VERSION: '2' })),
      ).toEqual(['TOKEN_ENC_KEY_V2: is required when TOKEN_ENC_CURRENT_VERSION is 2']);
      expect(
        problemsOf(() =>
          loadEnv(apiEnvSchema, {
            ...validDev,
            TOKEN_ENC_CURRENT_VERSION: '2',
            TOKEN_ENC_KEY_V2: DEV_TOKEN_ENC_KEY_V1,
          }),
        ),
      ).toEqual(['TOKEN_ENC_KEY_V2: must differ from TOKEN_ENC_KEY_V1']);
      const env = loadEnv(apiEnvSchema, {
        ...validDev,
        TOKEN_ENC_CURRENT_VERSION: '2',
        TOKEN_ENC_KEY_V2: keyOf(0x55),
      });
      expect(env.TOKEN_ENC_CURRENT_VERSION).toBe(2);
      expect(env.TOKEN_ENC_KEY_V2).toBe(keyOf(0x55));
    });

    it('publishes the same local placeholders as .env.example', () => {
      const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
      expect(example).toContain(`GOOGLE_CLIENT_ID=${DEV_GOOGLE_CLIENT_ID}`);
      expect(example).toContain(`GOOGLE_CLIENT_SECRET=${DEV_GOOGLE_CLIENT_SECRET}`);
      expect(example).toContain(`TOKEN_ENC_KEY_V1=${DEV_TOKEN_ENC_KEY_V1}`);
      expect(example).toContain(`OAUTH_COOKIE_SECRET=${DEV_OAUTH_COOKIE_SECRET}`);
    });
  });

  describe('production guards', () => {
    const prod = {
      ...validDev,
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://app.example.com',
      COOKIE_SECURE: 'true',
      ...productionSecrets,
      GMAIL_PUSH_AUDIENCE: 'https://api.example.com/webhooks/gmail',
      GMAIL_PUSH_SERVICE_ACCOUNT: 'gmail-push@peepo.iam.gserviceaccount.com',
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

    it('refuses the local development placeholders', () => {
      expect(
        problemsOf(() =>
          loadEnv(apiEnvSchema, { ...prod, TOKEN_ENC_KEY_V1: DEV_TOKEN_ENC_KEY_V1 }),
        ),
      ).toEqual(['TOKEN_ENC_KEY_V1: must not be the local development placeholder']);
      expect(
        problemsOf(() =>
          loadEnv(apiEnvSchema, { ...prod, GOOGLE_CLIENT_SECRET: DEV_GOOGLE_CLIENT_SECRET }),
        ),
      ).toEqual(['GOOGLE_CLIENT_SECRET: must not be the local development placeholder']);
      const problems = problemsOf(() =>
        loadEnv(apiEnvSchema, {
          ...prod,
          ...validDev,
          NODE_ENV: 'production',
          APP_ORIGIN: prod.APP_ORIGIN,
          COOKIE_SECURE: 'true',
        }),
      );
      expect(problems.join('\n')).not.toContain(DEV_TOKEN_ENC_KEY_V1);
      expect(problems.join('\n')).not.toContain(DEV_OAUTH_COOKIE_SECRET);
    });

    it('requires Pub/Sub webhook settings in production', () => {
      const { GMAIL_PUSH_AUDIENCE, GMAIL_PUSH_SERVICE_ACCOUNT, ...without } = prod;
      expect(GMAIL_PUSH_AUDIENCE).toBeDefined();
      expect(GMAIL_PUSH_SERVICE_ACCOUNT).toBeDefined();
      expect(problemsOf(() => loadEnv(apiEnvSchema, without)).sort()).toEqual([
        'GMAIL_PUSH_AUDIENCE: is required in production',
        'GMAIL_PUSH_SERVICE_ACCOUNT: is required in production',
      ]);
    });
  });
});

describe('worker env', () => {
  it('needs shared variables plus Google and token keys', () => {
    const env = loadEnv(workerEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: validDev.DATABASE_URL,
      REDIS_URL: 'rediss://cache.internal:6380',
      GOOGLE_CLIENT_ID: DEV_GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: DEV_GOOGLE_CLIENT_SECRET,
      TOKEN_ENC_KEY_V1: DEV_TOKEN_ENC_KEY_V1,
    });
    expect(env.REDIS_URL).toBe('rediss://cache.internal:6380');
    expect(env.BACKFILL_DAYS).toBe(60);
    expect(env.BACKFILL_MODE).toBe('full');
    expect(env.AI_PROVIDER).toBe('fake');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENAI_BASE_URL).toBe('https://api.openai.com/v1');
    expect(env.OPENAI_TRIAGE_MODEL).toBe('gpt-5-nano');
    expect(env.OPENAI_EXTRACT_MODEL).toBe('gpt-5-mini');
  });

  it('allows the fake provider without an API key and requires a key for OpenAI', () => {
    const base = {
      NODE_ENV: 'test',
      DATABASE_URL: validDev.DATABASE_URL,
      REDIS_URL: validDev.REDIS_URL,
      GOOGLE_CLIENT_ID: DEV_GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: DEV_GOOGLE_CLIENT_SECRET,
      TOKEN_ENC_KEY_V1: DEV_TOKEN_ENC_KEY_V1,
    };
    expect(loadEnv(workerEnvSchema, { ...base, AI_PROVIDER: 'fake' }).AI_PROVIDER).toBe('fake');
    expect(
      problemsOf(() => loadEnv(workerEnvSchema, { ...base, AI_PROVIDER: 'openai' })),
    ).toContain('OPENAI_API_KEY: is required when AI_PROVIDER is openai');
    expect(
      loadEnv(workerEnvSchema, {
        ...base,
        AI_PROVIDER: 'openai',
        OPENAI_API_KEY: 'sk-test-openai-key',
        OPENAI_BASE_URL: 'https://example.openai.azure.com/v1',
        OPENAI_TRIAGE_MODEL: 'custom-triage',
        OPENAI_EXTRACT_MODEL: 'custom-extract',
      }),
    ).toMatchObject({
      OPENAI_TRIAGE_MODEL: 'custom-triage',
      OPENAI_EXTRACT_MODEL: 'custom-extract',
      OPENAI_BASE_URL: 'https://example.openai.azure.com/v1',
    });
  });

  it('rejects a missing OpenAI key in production when OpenAI is selected', () => {
    const problems = problemsOf(() =>
      loadEnv(workerEnvSchema, {
        NODE_ENV: 'production',
        DATABASE_URL: validDev.DATABASE_URL,
        REDIS_URL: validDev.REDIS_URL,
        GOOGLE_CLIENT_ID: 'prod-client-id',
        GOOGLE_CLIENT_SECRET: 'prod-client-secret',
        TOKEN_ENC_KEY_V1: keyOf(0x33),
        GMAIL_PUBSUB_TOPIC: 'projects/peepo/topics/gmail',
        AI_PROVIDER: 'openai',
      }),
    );
    expect(problems).toContain('OPENAI_API_KEY: is required when AI_PROVIDER is openai');
  });

  it('never echoes the OpenAI API key in env errors', () => {
    const secret = 'sk-super-secret-openai-key-value';
    const problems = problemsOf(() =>
      loadEnv(workerEnvSchema, {
        NODE_ENV: 'test',
        DATABASE_URL: validDev.DATABASE_URL,
        REDIS_URL: validDev.REDIS_URL,
        GOOGLE_CLIENT_ID: DEV_GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: DEV_GOOGLE_CLIENT_SECRET,
        TOKEN_ENC_KEY_V1: DEV_TOKEN_ENC_KEY_V1,
        AI_PROVIDER: 'openai',
        OPENAI_API_KEY: `${secret} with spaces`,
      }),
    );
    expect(problems.join('\n')).toContain('OPENAI_API_KEY');
    expect(problems.join('\n')).not.toContain(secret);
  });

  it('requires GMAIL_PUBSUB_TOPIC in production', () => {
    const problems = problemsOf(() =>
      loadEnv(workerEnvSchema, {
        NODE_ENV: 'production',
        DATABASE_URL: validDev.DATABASE_URL,
        REDIS_URL: validDev.REDIS_URL,
        GOOGLE_CLIENT_ID: 'prod-client-id',
        GOOGLE_CLIENT_SECRET: 'prod-client-secret',
        TOKEN_ENC_KEY_V1: keyOf(0x33),
      }),
    );
    expect(problems).toContain('GMAIL_PUBSUB_TOPIC: is required in production');
  });
});

describe('backfill env', () => {
  it('defaults BACKFILL_DAYS/MODE and rejects invalid days', () => {
    expect(loadEnv(apiEnvSchema, validDev).BACKFILL_DAYS).toBe(60);
    expect(loadEnv(apiEnvSchema, { ...validDev, BACKFILL_DAYS: '30' }).BACKFILL_DAYS).toBe(30);
    expect(loadEnv(apiEnvSchema, { ...validDev, BACKFILL_MODE: 'priority' }).BACKFILL_MODE).toBe(
      'priority',
    );
    expect(
      problemsOf(() => loadEnv(apiEnvSchema, { ...validDev, BACKFILL_DAYS: '45' }))[0],
    ).toMatch(/^BACKFILL_DAYS:/);
  });
});
