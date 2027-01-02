import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

/**
 * Keys whose values must never reach a log line: credentials, session material, OAuth codes,
 * and email content or PII. Matched at the top level and up to three levels deep.
 * Log ids and error codes instead.
 *
 * `code` and `state` are deliberately not listed: they would also hide error codes such as
 * ECONNREFUSED. OAuth `code`/`state` arrive only in query strings, and the HTTP request
 * serializer (apps/api) logs paths without query strings.
 */
export const SENSITIVE_KEYS = [
  'authorization',
  'cookie',
  'set-cookie',
  'password',
  'secret',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'access_token',
  'refresh_token',
  'id_token',
  'apiKey',
  'codeVerifier',
  'code_verifier',
  'authorizationCode',
  'authorization_code',
  'tokenHash',
  'clientSecret',
  'client_secret',
  'oauthCookieSecret',
  'accessTokenEnc',
  'refreshTokenEnc',
  'TOKEN_ENC_KEY_V1',
  'TOKEN_ENC_KEY_V2',
  'OAUTH_COOKIE_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'OPENAI_API_KEY',
  'openaiApiKey',
  'api_key',
  'prompt',
  'prompts',
  'completion',
  'messages',
  'modelResponse',
  'refusal',
  'bodyText',
  'subject',
  'snippet',
  'body',
  'html',
  'text',
  'cleanedText',
  'plainText',
  'payload',
  'parts',
  'calendar',
  'meetingUrl',
  'email',
  'emailAddress',
  'fromAddress',
  'toAddress',
] as const;

function redactPaths(): string[] {
  const paths: string[] = [];
  for (const key of SENSITIVE_KEYS) {
    const k = /^[A-Za-z_$][\w$]*$/.test(key) ? key : `["${key}"]`;
    const join = (prefix: string) => (k.startsWith('[') ? `${prefix}${k}` : `${prefix}.${k}`);
    paths.push(k, join('*'), join('*.*'), join('*.*.*'));
  }
  return paths;
}

export const REDACT_CENSOR = '[REDACTED]';

export interface CreateLoggerOptions {
  level: string;
  service: string;
  /** For tests: capture output instead of writing to stdout. */
  destination?: DestinationStream;
}

export function createLogger({ level, service, destination }: CreateLoggerOptions): Logger {
  const options: LoggerOptions = {
    level,
    base: { service },
    redact: { paths: redactPaths(), censor: REDACT_CENSOR },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
  };
  return destination ? pino(options, destination) : pino(options);
}

export type { Logger };

/** Error names whose messages or properties may contain query arguments or row values. */
const DATA_BEARING_ERROR = /^(Prisma|DriverAdapterError$|DatabaseError$)/;

export interface LoggableError {
  type: string;
  code?: string;
  message?: string;
  stack?: string[];
  cause?: LoggableError;
}

/**
 * Converts an error into a log-safe shape. Use it instead of logging an error object directly.
 *
 * - Only `name`, `code`, `message` and stack frames are kept. Other enumerable properties are
 *   dropped: a Postgres error's `detail` holds row values (`Key (email)=(…) already exists`),
 *   and Prisma's `meta` can carry the same text.
 * - Database and Prisma error messages are dropped too: Prisma validation errors print the
 *   full query arguments, which can include email subjects or addresses.
 * - Stack frames are kept without the first line, which repeats the message.
 */
export function toLoggableError(err: unknown, depth = 0): LoggableError {
  if (!(err instanceof Error)) return { type: typeof err };
  const out: LoggableError = { type: err.name };
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') out.code = String(code);
  if (!DATA_BEARING_ERROR.test(err.name)) out.message = err.message;
  if (err.stack !== undefined) {
    out.stack = err.stack
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('at '));
  }
  if (err.cause !== undefined && depth < 3) out.cause = toLoggableError(err.cause, depth + 1);
  return out;
}
