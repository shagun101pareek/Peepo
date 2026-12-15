import { describe, expect, it } from 'vitest';
import {
  ERROR_HTTP_STATUS,
  ErrorCode,
  ErrorEnvelope,
  PaginationQuery,
  paginated,
} from '../src/index.ts';
import { z } from 'zod';

describe('error envelope', () => {
  it('maps every error code to a 4xx/5xx status', () => {
    for (const status of Object.values(ERROR_HTTP_STATUS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
    }
    expect(ErrorCode.options).toHaveLength(Object.keys(ERROR_HTTP_STATUS).length);
  });

  it('accepts a well-formed envelope and rejects unknown codes', () => {
    expect(ErrorEnvelope.safeParse({ error: { code: 'NOT_FOUND', message: 'x' } }).success).toBe(
      true,
    );
    expect(ErrorEnvelope.safeParse({ error: { code: 'TEAPOT', message: 'x' } }).success).toBe(
      false,
    );
  });
});

describe('pagination', () => {
  it('defaults and bounds the limit', () => {
    expect(PaginationQuery.parse({})).toEqual({ limit: 50 });
    expect(PaginationQuery.parse({ limit: '10' }).limit).toBe(10);
    expect(PaginationQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(PaginationQuery.safeParse({ limit: '101' }).success).toBe(false);
  });

  it('builds a typed page schema', () => {
    const Page = paginated(z.object({ id: z.string() }));
    expect(Page.parse({ items: [{ id: 'a' }], nextCursor: null })).toEqual({
      items: [{ id: 'a' }],
      nextCursor: null,
    });
  });
});
