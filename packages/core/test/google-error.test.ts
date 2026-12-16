import { describe, expect, it } from 'vitest';
import { GoogleApiError, classifyGoogleFailure } from '../src/index.ts';

describe('Google failure classification', () => {
  it('treats invalid_grant as permanent and does not keep the provider message', () => {
    const kind = classifyGoogleFailure(400, {
      error: 'invalid_grant',
      error_description: 'Token has been expired or revoked.',
    });
    expect(kind).toBe('invalid_grant');
    const err = new GoogleApiError(kind, 400);
    expect(err.message).toBe('Google request failed');
    expect(err.message).not.toContain('revoked');
  });

  it('separates rate limits, missing messages, and transient outages', () => {
    expect(classifyGoogleFailure(429, {})).toBe('rate_limited');
    expect(
      classifyGoogleFailure(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } }),
    ).toBe('rate_limited');
    expect(classifyGoogleFailure(404, {})).toBe('not_found');
    expect(classifyGoogleFailure(503, {})).toBe('transient');
    expect(classifyGoogleFailure(400, { error: 'invalid_request' })).toBe('permanent');
  });
});
