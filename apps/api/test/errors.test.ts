import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '@peepo/core';
import { errorHandler, notFoundHandler } from '../src/middleware/errors.ts';
import { requestContext } from '../src/middleware/request-context.ts';
import { captureLogger } from './support.ts';

/**
 * The production error middleware mounted on a minimal Express app with routes that throw.
 * The real API has no route that throws on purpose, so this is how the 500 path is exercised.
 */
function appThatThrows(error: () => unknown) {
  const { logger, output } = captureLogger();
  const app = express();
  app.use(requestContext(logger));
  app.get('/sync', () => {
    throw error();
  });
  app.get('/async', async () => {
    await Promise.resolve();
    throw error();
  });
  app.use(notFoundHandler);
  app.use(errorHandler);
  return { app, output };
}

describe('central error handler', () => {
  it('turns an unexpected error into a 500 envelope with no message or stack', async () => {
    const { app, output } = appThatThrows(
      () => new Error('connection to postgres://admin:hunter2@db failed'),
    );
    for (const path of ['/sync', '/async']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
      expect(res.text).not.toContain('hunter2');
      expect(res.text).not.toMatch(/at .*\.ts:\d+/);
    }
    // The error is logged server-side, as a log-safe structure.
    expect(output()).toContain('"msg":"request failed"');
    expect(output()).toContain('"type":"Error"');
  });

  it('passes AppErrors through with their code, status and details', async () => {
    const { app } = appThatThrows(
      () => new AppError('CONFLICT', 'Already exists', { details: { field: 'x' } }),
    );
    const res = await request(app).get('/sync');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { code: 'CONFLICT', message: 'Already exists', details: { field: 'x' } },
    });
  });

  it('maps a ZodError to VALIDATION_ERROR with paths and messages but not the input', async () => {
    const { app } = appThatThrows(() => {
      const r = z.object({ email: z.email() }).safeParse({ email: 'not-an-email-secret-value' });
      return r.error;
    });
    const res = await request(app).get('/sync');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].path).toEqual(['email']);
    expect(res.text).not.toContain('secret-value');
  });

  it('does not log 4xx errors as failures', async () => {
    const { app, output } = appThatThrows(() => new AppError('NOT_FOUND', 'x'));
    await request(app).get('/sync');
    expect(output()).not.toContain('request failed');
  });
});
