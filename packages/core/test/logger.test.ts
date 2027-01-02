import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { REDACT_CENSOR, createLogger, toLoggableError } from '../src/index.ts';

function capture() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  const logger = createLogger({ level: 'trace', service: 'test', destination });
  return { logger, output: () => lines.join('') };
}

const SECRETS = {
  bearer: 'Bearer ya29.a0AfH6SMBsecretAccessToken',
  refresh: '1//0gSecretRefreshToken',
  cookie: '__Host-peepo_session=abcdef0123456789',
  subject: 'Interview invitation for Jane Doe',
  snippet: 'Hi Jane, we would like to invite you',
  emailAddress: 'jane.doe@example.com',
  verifier: 'pkce-verifier-secret',
  authCode: '4/0A-auth-code-secret',
  tokenHash: 'session-token-hash-secret',
  clientSecret: 'google-client-secret-value',
  encKey: 'encryption-key-secret',
  cookieKey: 'oauth-cookie-key-secret',
};

describe('logger redaction', () => {
  it('redacts sensitive keys at the top level and when nested', () => {
    const { logger, output } = capture();
    logger.info({
      authorization: SECRETS.bearer,
      refreshToken: SECRETS.refresh,
      req: { headers: { cookie: SECRETS.cookie, authorization: SECRETS.bearer } },
      res: { headers: { 'set-cookie': SECRETS.cookie } },
      message: {
        meta: {
          subject: SECRETS.subject,
          snippet: SECRETS.snippet,
          fromAddress: SECRETS.emailAddress,
        },
      },
      mailbox: { emailAddress: SECRETS.emailAddress },
      content: {
        cleanedText: 'full cleaned body must not appear',
        payload: { mimeType: 'text/plain', body: { data: 'c2VjcmV0' } },
        calendar: { summary: 'secret interview' },
      },
      tokens: {
        access_token: SECRETS.bearer,
        refresh_token: SECRETS.refresh,
        id_token: SECRETS.bearer,
      },
      codeVerifier: 'pkce-verifier-secret',
      code_verifier: 'pkce-verifier-secret',
      authorizationCode: '4/0A-auth-code-secret',
      tokenHash: 'session-token-hash-secret',
      client_secret: 'google-client-secret-value',
      TOKEN_ENC_KEY_V1: 'encryption-key-secret',
      OAUTH_COOKIE_SECRET: 'oauth-cookie-key-secret',
      GOOGLE_CLIENT_SECRET: 'google-client-secret-value',
      OPENAI_API_KEY: 'sk-openai-secret-key',
      openaiApiKey: 'sk-openai-secret-key',
      prompt: 'classify this secret email body',
      bodyText: 'full extracted body must not appear',
      modelResponse: '{"company":"SecretCorp"}',
      refusal: 'I cannot process this email',
    });
    const out = output();
    for (const secret of Object.values(SECRETS)) expect(out).not.toContain(secret);
    expect(out).not.toContain('full cleaned body must not appear');
    expect(out).not.toContain('secret interview');
    expect(out).not.toContain('sk-openai-secret-key');
    expect(out).not.toContain('classify this secret email body');
    expect(out).not.toContain('full extracted body must not appear');
    expect(out).not.toContain('SecretCorp');
    expect(out).not.toContain('I cannot process this email');
    expect(out).toContain(REDACT_CENSOR);
  });

  it('keeps ids and error codes', () => {
    const { logger, output } = capture();
    const err = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });
    logger.error({ emailMessageId: '0193b1c2-aaaa-7bbb-8ccc-000000000001', err }, 'db error');
    const line = JSON.parse(output()) as Record<string, unknown> & { err: { code: string } };
    expect(line['emailMessageId']).toBe('0193b1c2-aaaa-7bbb-8ccc-000000000001');
    expect(line.err.code).toBe('ECONNREFUSED');
    expect(line['service']).toBe('test');
    expect(line['level']).toBe('error');
  });
});

describe('toLoggableError', () => {
  it('keeps type, code, message and stack frames of ordinary errors', () => {
    const err = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });
    const out = toLoggableError(err);
    expect(out).toMatchObject({ type: 'Error', code: 'ECONNREFUSED', message: 'connect failed' });
    expect(out.stack?.length).toBeGreaterThan(0);
    expect(out.stack?.every((l) => l.startsWith('at '))).toBe(true);
  });

  it('drops messages and extra properties of database errors, which can contain row values', () => {
    class DatabaseError extends Error {
      override name = 'DatabaseError';
      code = '23505';
      detail = `Key (email)=(${SECRETS.emailAddress}) already exists.`;
    }
    class PrismaClientValidationError extends Error {
      override name = 'PrismaClientValidationError';
    }
    const pg = new DatabaseError('duplicate key value violates unique constraint');
    const prisma = new PrismaClientValidationError(
      `Invalid args { subject: "${SECRETS.subject}" }`,
      {
        cause: pg,
      },
    );
    const serialized = JSON.stringify(toLoggableError(prisma));
    expect(serialized).not.toContain(SECRETS.emailAddress);
    expect(serialized).not.toContain(SECRETS.subject);
    expect(toLoggableError(prisma)).toMatchObject({
      type: 'PrismaClientValidationError',
      cause: { type: 'DatabaseError', code: '23505' },
    });
  });

  it('handles non-Error values and bounds cause depth', () => {
    expect(toLoggableError('boom')).toEqual({ type: 'string' });
    let err = new Error('leaf');
    for (let i = 0; i < 10; i++) err = new Error(`level ${String(i)}`, { cause: err });
    let depth = 0;
    for (let e = toLoggableError(err); e.cause; e = e.cause) depth++;
    expect(depth).toBe(3);
  });
});
