/**
 * Classification of Google OAuth and Gmail HTTP failures.
 *
 * `invalid_grant` is permanent: the mailbox needs the user to reconnect, and callers must
 * not retry it. Rate limits and 5xx are temporary. The message is fixed so a response body
 * cannot reach logs through the error text.
 */

export type GoogleFailureKind =
  'invalid_grant' | 'rate_limited' | 'not_found' | 'transient' | 'permanent';

export class GoogleApiError extends Error {
  readonly kind: GoogleFailureKind;
  readonly status: number;
  constructor(kind: GoogleFailureKind, status: number) {
    super('Google request failed');
    this.name = 'GoogleApiError';
    this.kind = kind;
    this.status = status;
  }
}

/** Maps an HTTP status and a parsed JSON body to a failure kind. Network failures are transient. */
export function classifyGoogleFailure(status: number, body: unknown): GoogleFailureKind {
  const error =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)['error']
      : undefined;
  const code =
    typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null
        ? (error as Record<string, unknown>)['status']
        : undefined;
  const reason = googleReason(error);
  if (code === 'invalid_grant' || reason === 'invalid_grant') return 'invalid_grant';
  if (status === 429 || reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
    return 'rate_limited';
  }
  if (status === 404) return 'not_found';
  if (status === 408 || status >= 500) return 'transient';
  return 'permanent';
}

function googleReason(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('errors' in error)) return undefined;
  const reason = reasonOnFirst(error.errors);
  return typeof reason === 'string' ? reason : undefined;
}

function reasonOnFirst(errors: unknown): unknown {
  if (!Array.isArray(errors) || errors.length === 0) return undefined;
  const first: unknown = errors[0];
  if (typeof first !== 'object' || first === null || !('reason' in first)) return undefined;
  return first.reason;
}
