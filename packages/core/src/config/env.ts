import { z } from 'zod';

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
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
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
  });
export type ApiEnv = z.infer<typeof apiEnvSchema>;

export const workerEnvSchema = z.object({ ...baseShape });
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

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
