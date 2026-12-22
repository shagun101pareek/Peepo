import { describe, expect, it } from 'vitest';
import { GoogleApiError, createGoogleClient } from '@peepo/core';

const NOW = new Date('2026-06-01T12:00:00.000Z');

function jsonResponse(status: number, json: unknown): Response {
  return new Response(JSON.stringify(json ?? null), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Google HTTP client', () => {
  it('parses a token response and treats a missing refresh token as absent', async () => {
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      now: () => NOW,
      fetch: async () =>
        jsonResponse(200, {
          access_token: 'ya29.access',
          expires_in: 3600,
          scope: 'openid email',
        }),
    });
    const tokens = await client.exchangeCode({
      code: 'code',
      codeVerifier: 'verifier',
      redirectUri: 'http://localhost:3000/api/v1/auth/google/callback',
    });
    expect(tokens).toEqual({
      accessToken: 'ya29.access',
      refreshToken: null,
      idToken: null,
      expiresAt: new Date(NOW.getTime() + 3_600_000),
      scopes: ['openid', 'email'],
    });
  });

  it('classifies invalid_grant and rate limits without keeping the response body', async () => {
    const bodies = [
      {
        status: 400,
        json: { error: 'invalid_grant', error_description: 'Token has been revoked' },
      },
      { status: 429, json: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } },
    ];
    let call = 0;
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async () => {
        const body = bodies[call];
        call += 1;
        return jsonResponse(body?.status ?? 500, body?.json);
      },
    });
    await expect(client.refresh('1//refresh')).rejects.toMatchObject({
      name: 'GoogleApiError',
      kind: 'invalid_grant',
      message: 'Google request failed',
    });
    await expect(client.refresh('1//refresh')).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('lowercases the Gmail profile address', async () => {
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async () => jsonResponse(200, { emailAddress: 'Ada@Gmail.com', historyId: '99' }),
    });
    await expect(client.gmailProfile('ya29.access')).resolves.toEqual({
      emailAddress: 'ada@gmail.com',
      historyId: '99',
    });
  });

  it('treats a network failure as transient and still completes a revoke', async () => {
    let calls = 0;
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async () => {
        calls += 1;
        throw new Error('socket hang up');
      },
    });
    await expect(client.refresh('1//refresh')).rejects.toBeInstanceOf(GoogleApiError);
    await expect(client.refresh('1//refresh')).rejects.toMatchObject({
      kind: 'transient',
      status: 0,
    });
    await expect(client.revoke('1//refresh')).resolves.toBeUndefined();
    expect(calls).toBe(3);
  });

  it('parses messages.list and metadata get responses', async () => {
    const calls: string[] = [];
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        if (url.includes('/messages?')) {
          return jsonResponse(200, {
            messages: [{ id: 'm1', threadId: 't1' }],
            nextPageToken: 'page-2',
          });
        }
        return jsonResponse(200, {
          id: 'm1',
          threadId: 't1',
          labelIds: ['INBOX'],
          snippet: 'Hello',
          internalDate: '1717200000000',
          payload: {
            headers: [
              { name: 'From', value: 'Recruiter <jobs@greenhouse.io>' },
              { name: 'Subject', value: 'Interview' },
            ],
          },
        });
      },
    });
    await expect(client.listMessages('ya29', { q: 'after:1' })).resolves.toEqual({
      messages: [{ id: 'm1', threadId: 't1' }],
      nextPageToken: 'page-2',
    });
    await expect(client.getMessageMetadata('ya29', 'm1')).resolves.toMatchObject({
      id: 'm1',
      snippet: 'Hello',
      headers: { from: 'Recruiter <jobs@greenhouse.io>', subject: 'Interview' },
    });
    expect(calls[0]).toContain('q=after%3A1');
    expect(calls[1]).toContain('format=metadata');
  });
});
