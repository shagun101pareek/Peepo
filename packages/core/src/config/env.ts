import { z } from 'zod';
import { isZeroKey, parseKeyMaterial } from '../crypto/tokens.ts';

/**
 * Values shipped in `.env.example` so a clean checkout can boot locally.
 * Production startup rejects them: a deploy that copied the example file must not encrypt
 * tokens or sign cookies with keys that are in the repository.
 */
export const DEV_TOKEN_ENC_KEY_V1 = 'ERERERERERERERERERERERERERERERERERERERERERE=';
export const DEV_OAUTH_COOKIE_SECRET = 'IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=';
export const DEV_GOOGLE_CLIENT_ID = 'local-dev-client';
export const DEV_GOOGLE_CLIENT_SECRET = 'local-dev-secret';

/**
 * Environment validation. Each process (api, worker) has its own schema built from shared pieces.
 * Failures report variable *names* and the kind of problem only, never the values, because values
 * are usually secrets or connection strings with credentials.
 */

/** "true" / "false" only. `z.coerce.boolean()` would turn the string "false" into true. */
const booleanString = z.enum(['true', 'false']).transform((v) => v === 'true');

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });
const redisUrl = z.url({ protocol: /^rediss?$/ });

/** An origin: scheme + host (+ port), nothing else. Compared byte-for-byte against the Origin header. */
const origin = z.url({ protocol: /^https?$/ }).refine((v) => new URL(v).origin === v, {
  error: 'must be an origin like https://app.example.com (no path, no trailing slash)',
});

/** 32 bytes, standard base64. Rejects the all-zero key. The error text never includes the value. */
const keyMaterial = z.string().superRefine((value, ctx) => {
  const key = parseKeyMaterial(value);
  if (key === undefined) {
    ctx.addIssue({ code: 'custom', message: 'must be 32 bytes, standard base64' });
    return;
  }
  if (isZeroKey(key)) {
    ctx.addIssue({ code: 'custom', message: 'must not be an all-zero key' });
  }
});

/** Google client id or secret. Whitespace is rejected. Tests may use short stand-in values. */
const googleCredential = z
  .string()
  .min(8)
  .max(256)
  .refine((value) => !/\s/.test(value), { error: 'must not contain whitespace' });

const backfillDays = z.coerce
  .number()
  .int()
  .refine((v) => v === 30 || v === 60 || v === 90, { error: 'must be 30, 60, or 90' })
  .default(60);

const backfillMode = z.enum(['full', 'priority']).default('full');

const pubsubTopic = z.string().regex(/^projects\/[a-z0-9-]+\/topics\/[A-Za-z][A-Za-z0-9._~-]*$/, {
  error: 'must be a Pub/Sub topic like projects/my-project/topics/gmail-mailbox-updates',
});

const httpsOrHttpUrl = z.url({ protocol: /^https?$/ });

const openaiApiKey = z
  .string()
  .min(8)
  .max(256)
  .refine((value) => !/\s/.test(value), { error: 'must not contain whitespace' });

const openaiModel = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !/\s/.test(value), { error: 'must not contain whitespace' });

const serviceAccountEmail = z
  .email()
  .max(256)
  .refine((value) => !/\s/.test(value), { error: 'must not contain whitespace' });

const tokenKeyFields = {
  /**
   * AES-256-GCM key for mailbox tokens. Uppercase form of ARCHITECTURE.md's `TOKEN_ENC_KEY_v1`.
   * `TOKEN_ENC_KEY_V2` is the rotation slot. New ciphertext uses `TOKEN_ENC_CURRENT_VERSION`.
   */
  TOKEN_ENC_KEY_V1: keyMaterial,
  TOKEN_ENC_KEY_V2: keyMaterial.optional(),
  TOKEN_ENC_CURRENT_VERSION: z.coerce.number().int().min(1).max(2).default(1),
} as const;

const googleCredentialFields = {
  GOOGLE_CLIENT_ID: googleCredential,
  GOOGLE_CLIENT_SECRET: googleCredential,
} as const;

const baseShape = {
  NODE_ENV: z.enum(['development', 'test', 'production']),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: postgresUrl,
  REDIS_URL: redisUrl,
  /** Set by the build (Docker build arg / Railway). Optional; reported by /api/v1/meta. */
  GIT_COMMIT: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional(),
  BACKFILL_DAYS: backfillDays,
  BACKFILL_MODE: backfillMode,
};

export const apiEnvSchema = z
  .object({
    ...baseShape,
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    APP_ORIGIN: origin,
    /**
     * Number of reverse proxies in front of the API whose X-Forwarded-* headers we trust.
     * Never "true": that would trust whatever a client puts in X-Forwarded-For.
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    COOKIE_SECURE: booleanString,
    ...googleCredentialFields,
    ...tokenKeyFields,
    /** HMAC key for the OAuth state cookie. Separate from the token encryption key. */
    OAUTH_COOKIE_SECRET: keyMaterial,
    /** Exact webhook URL configured as the Pub/Sub push audience. Optional outside production. */
    GMAIL_PUSH_AUDIENCE: httpsOrHttpUrl.optional(),
    /** Service account email expected on the Pub/Sub OIDC token. Optional outside production. */
    GMAIL_PUSH_SERVICE_ACCOUNT: serviceAccountEmail.optional(),
  })
  .superRefine((env, ctx) => {
    refineTokenKeys(env, ctx);
    if (env.OAUTH_COOKIE_SECRET === env.TOKEN_ENC_KEY_V1) {
      ctx.addIssue({
        code: 'custom',
        path: ['OAUTH_COOKIE_SECRET'],
        message: 'must differ from TOKEN_ENC_KEY_V1',
      });
    }
    if (env.NODE_ENV !== 'production') return;
    if (env.GMAIL_PUSH_AUDIENCE === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['GMAIL_PUSH_AUDIENCE'],
        message: 'is required in production',
      });
    } else if (!env.GMAIL_PUSH_AUDIENCE.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['GMAIL_PUSH_AUDIENCE'],
        message: 'must use https in production',
      });
    }
    if (env.GMAIL_PUSH_SERVICE_ACCOUNT === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['GMAIL_PUSH_SERVICE_ACCOUNT'],
        message: 'is required in production',
      });
    }
    if (!env.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'must be true in production',
      });
    }
    if (!env.APP_ORIGIN.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['APP_ORIGIN'],
        message: 'must use https in production',
      });
    }
    rejectDevPlaceholders(env, ctx, true);
  });
export type ApiEnv = z.infer<typeof apiEnvSchema>;

export const workerEnvSchema = z
  .object({
    ...baseShape,
    ...googleCredentialFields,
    ...tokenKeyFields,
    /** Full Pub/Sub topic name passed to users.watch. Optional outside production. */
    GMAIL_PUBSUB_TOPIC: pubsubTopic.optional(),
    /** Sweep interval override. Defaults: 60s in development/test, 15 min in production. */
    SYNC_SWEEP_EVERY_MS: z.coerce.number().int().min(5_000).max(3_600_000).optional(),
    /**
     * `fake` is the default until email-process calls the AI client.
     * Selecting `openai` requires `OPENAI_API_KEY` in every environment, including production.
     */
    AI_PROVIDER: z.enum(['openai', 'fake']).default('fake'),
    OPENAI_API_KEY: openaiApiKey.optional(),
    OPENAI_BASE_URL: httpsOrHttpUrl.default('https://api.openai.com/v1'),
    OPENAI_TRIAGE_MODEL: openaiModel.default('gpt-5-nano'),
    OPENAI_EXTRACT_MODEL: openaiModel.default('gpt-5-mini'),
  })
  .superRefine((env, ctx) => {
    refineTokenKeys(env, ctx);
    if (env.AI_PROVIDER === 'openai' && env.OPENAI_API_KEY === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENAI_API_KEY'],
        message: 'is required when AI_PROVIDER is openai',
      });
    }
    if (env.NODE_ENV !== 'production') return;
    rejectDevPlaceholders(env, ctx, false);
    if (env.GMAIL_PUBSUB_TOPIC === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['GMAIL_PUBSUB_TOPIC'],
        message: 'is required in production',
      });
    }
  });
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

function refineTokenKeys(
  env: {
    TOKEN_ENC_CURRENT_VERSION: number;
    TOKEN_ENC_KEY_V1: string;
    TOKEN_ENC_KEY_V2?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (env.TOKEN_ENC_CURRENT_VERSION === 2 && env.TOKEN_ENC_KEY_V2 === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['TOKEN_ENC_KEY_V2'],
      message: 'is required when TOKEN_ENC_CURRENT_VERSION is 2',
    });
  }
  if (env.TOKEN_ENC_KEY_V2 !== undefined && env.TOKEN_ENC_KEY_V2 === env.TOKEN_ENC_KEY_V1) {
    ctx.addIssue({
      code: 'custom',
      path: ['TOKEN_ENC_KEY_V2'],
      message: 'must differ from TOKEN_ENC_KEY_V1',
    });
  }
}

function rejectDevPlaceholders(
  env: {
    TOKEN_ENC_KEY_V1: string;
    TOKEN_ENC_KEY_V2?: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    OAUTH_COOKIE_SECRET?: string;
  },
  ctx: z.RefinementCtx,
  includeOauthCookie: boolean,
): void {
  const checks: Array<readonly [string, string, string]> = [
    ['TOKEN_ENC_KEY_V1', env.TOKEN_ENC_KEY_V1, DEV_TOKEN_ENC_KEY_V1],
    ['GOOGLE_CLIENT_ID', env.GOOGLE_CLIENT_ID, DEV_GOOGLE_CLIENT_ID],
    ['GOOGLE_CLIENT_SECRET', env.GOOGLE_CLIENT_SECRET, DEV_GOOGLE_CLIENT_SECRET],
  ];
  if (includeOauthCookie && env.OAUTH_COOKIE_SECRET !== undefined) {
    checks.push(['OAUTH_COOKIE_SECRET', env.OAUTH_COOKIE_SECRET, DEV_OAUTH_COOKIE_SECRET]);
  }
  for (const [name, value, placeholder] of checks) {
    if (value === placeholder) {
      ctx.addIssue({
        code: 'custom',
        path: [name],
        message: 'must not be the local development placeholder',
      });
    }
  }
  if (
    env.TOKEN_ENC_KEY_V2 === DEV_TOKEN_ENC_KEY_V1 ||
    env.TOKEN_ENC_KEY_V2 === DEV_OAUTH_COOKIE_SECRET
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['TOKEN_ENC_KEY_V2'],
      message: 'must not be a local development placeholder',
    });
  }
}

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Invalid environment configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** Parse `source` (default: process.env) against `schema`, or throw a ConfigError naming the bad variables. */
export function loadEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.infer<S> {
  // Treat empty strings as unset so `FOO=` in an env file behaves like a missing variable.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const result = schema.safeParse(cleaned);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.') || '(root)';
    const kind = issue.code === 'custom' ? issue.message : describeIssue(issue);
    return `${name}: ${kind}`;
  });
  throw new ConfigError(problems);
}

/** Describes a Zod issue without echoing the received value. */
function describeIssue(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined ? 'is required' : `must be a ${issue.expected}`;
    case 'invalid_value':
      return `must be one of: ${issue.values.map(String).join(', ')}`;
    case 'invalid_format':
      return issue.format === 'url'
        ? 'must be a valid URL with an allowed scheme'
        : `invalid ${issue.format}`;
    case 'too_small':
      return `is too short / too small (minimum ${String(issue.minimum)})`;
    case 'too_big':
      return `is too long / too large (maximum ${String(issue.maximum)})`;
    default:
      return 'is invalid';
  }
}
