import { describe, expect, it } from 'vitest';
import { AppError, conflict, forbidden, notFound } from '../src/index.ts';

describe('AppError', () => {
  it('derives the HTTP status from the code', () => {
    expect(notFound().status).toBe(404);
    expect(forbidden().status).toBe(403);
    expect(conflict('dup', { field: 'x' })).toMatchObject({ status: 409, details: { field: 'x' } });
    expect(new AppError('SERVICE_UNAVAILABLE', 'down').status).toBe(503);
  });

  it('keeps the cause for logs without exposing it in details', () => {
    const cause = new Error('low-level');
    const err = new AppError('INTERNAL', 'failed', { cause });
    expect(err.cause).toBe(cause);
    expect(err.details).toBeUndefined();
  });
});
