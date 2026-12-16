import { ErrorEnvelope, type ErrorCode } from '@peepo/shared';
import type { z } from 'zod';

/** An API error response, carrying the code from the error envelope (ARCHITECTURE.md §11). */
export class ApiError extends Error {
  readonly code: ErrorCode | 'NETWORK_ERROR' | 'BAD_RESPONSE';
  readonly status: number;
  constructor(code: ApiError['code'], status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

/**
 * GETs a same-origin API path (always under /api, which Next.js rewrites to the API server) and
 * validates the response with the shared Zod schema, so a contract mismatch surfaces as an
 * error rather than as undefined fields in the UI.
 */
export async function getJson<S extends z.ZodType>(
  path: `/api/${string}`,
  schema: S,
): Promise<z.infer<S>> {
  let res: Response;
  try {
    res = await fetch(path, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError('NETWORK_ERROR', 0, 'Could not reach the server');
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const envelope = ErrorEnvelope.safeParse(body);
    if (envelope.success) {
      throw new ApiError(envelope.data.error.code, res.status, envelope.data.error.message);
    }
    throw new ApiError('BAD_RESPONSE', res.status, `Unexpected ${String(res.status)} response`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError('BAD_RESPONSE', res.status, 'Response did not match the contract');
  return parsed.data;
}

/** POST or DELETE with no response body. The browser sends the session cookie and the Origin header. */
export async function sendEmpty(path: `/api/${string}`, method: 'POST' | 'DELETE'): Promise<void> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError('NETWORK_ERROR', 0, 'Could not reach the server');
  }
  if (res.status === 204) return;
  const body: unknown = await res.json().catch(() => undefined);
  const envelope = ErrorEnvelope.safeParse(body);
  if (envelope.success) {
    throw new ApiError(envelope.data.error.code, res.status, envelope.data.error.message);
  }
  throw new ApiError('BAD_RESPONSE', res.status, `Unexpected ${String(res.status)} response`);
}
