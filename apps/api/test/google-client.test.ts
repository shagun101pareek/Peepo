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

  it('fetches format=full and returns cleaned in-memory content without the raw payload', async () => {
    const secret = 'Please join the interview on Thursday.';
    const calls: string[] = [];
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        return jsonResponse(200, {
          id: 'm1',
          threadId: 't1',
          labelIds: ['INBOX'],
          payload: {
            mimeType: 'text/plain',
            body: { data: Buffer.from(secret, 'utf8').toString('base64url') },
          },
        });
      },
    });
    const content = await client.getMessageContent('ya29', 'm1');
    expect(calls[0]).toContain('/messages/m1?format=full');
    expect(content).toEqual({
      id: 'm1',
      threadId: 't1',
      labelIds: ['INBOX'],
      text: secret,
      truncated: false,
      calendar: null,
    });
    expect(content).not.toHaveProperty('payload');
    expect(JSON.stringify(content)).not.toContain('mimeType');
  });

  it('requests history.list with typed historyTypes and parses the verified response fields', async () => {
    const calls: string[] = [];
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        return jsonResponse(200, {
          history: [
            {
              id: '10808996',
              messages: [{ id: 'ignored', threadId: 'ignored-thread' }],
              messagesAdded: [
                {
                  message: {
                    id: 'm-added',
                    threadId: 't-added',
                    labelIds: ['INBOX'],
                  },
                },
              ],
              messagesDeleted: [{ message: { id: 'm-deleted', threadId: 't-deleted' } }],
              labelsAdded: [
                {
                  message: { id: 'm-label-add', threadId: 't-label-add', labelIds: ['INBOX'] },
                  labelIds: ['INBOX'],
                },
              ],
              labelsRemoved: [
                {
                  message: { id: 'm-label-rm', threadId: 't-label-rm' },
                  labelIds: ['TRASH'],
                },
              ],
            },
          ],
          nextPageToken: 'page-2',
          historyId: '10809011',
        });
      },
    });
    await expect(
      client.listHistory('ya29', { startHistoryId: '100', pageToken: 'page-1' }),
    ).resolves.toEqual({
      history: [
        {
          id: '10808996',
          messagesAdded: [{ message: { id: 'm-added', threadId: 't-added', labelIds: ['INBOX'] } }],
          messagesDeleted: [{ message: { id: 'm-deleted', threadId: 't-deleted', labelIds: [] } }],
          labelsAdded: [
            {
              message: { id: 'm-label-add', threadId: 't-label-add', labelIds: ['INBOX'] },
              labelIds: ['INBOX'],
            },
          ],
          labelsRemoved: [
            {
              message: { id: 'm-label-rm', threadId: 't-label-rm', labelIds: [] },
              labelIds: ['TRASH'],
            },
          ],
        },
      ],
      nextPageToken: 'page-2',
      historyId: '10809011',
    });
    expect(calls[0]).toContain('startHistoryId=100');
    expect(calls[0]).toContain('pageToken=page-1');
    expect(calls[0]).toContain('historyTypes=messageAdded');
    expect(calls[0]).toContain('historyTypes=messageDeleted');
    expect(calls[0]).toContain('historyTypes=labelAdded');
    expect(calls[0]).toContain('historyTypes=labelRemoved');
  });

  it('treats a missing history array as no changes and maps history 404 to not_found', async () => {
    let call = 0;
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async () => {
        call += 1;
        if (call === 1) return jsonResponse(200, { historyId: '200' });
        return jsonResponse(404, { error: { code: 404, message: 'notFound' } });
      },
    });
    await expect(client.listHistory('ya29', { startHistoryId: '100' })).resolves.toEqual({
      history: [],
      nextPageToken: null,
      historyId: '200',
    });
    await expect(client.listHistory('ya29', { startHistoryId: '1' })).rejects.toMatchObject({
      kind: 'not_found',
      status: 404,
    });
  });

  it('registers a watch with an empty label filter and parses expiration without treating historyId as a cursor', async () => {
    const bodies: unknown[] = [];
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async (_input, init) => {
        const raw = typeof init?.body === 'string' ? init.body : '{}';
        bodies.push(JSON.parse(raw));
        return jsonResponse(200, { historyId: '999', expiration: '1431990098200' });
      },
    });
    await expect(
      client.watchMailbox('ya29', { topicName: 'projects/peepo/topics/gmail' }),
    ).resolves.toEqual({
      historyId: '999',
      expiration: new Date(1431990098200),
    });
    expect(bodies[0]).toEqual({
      topicName: 'projects/peepo/topics/gmail',
      labelIds: [],
    });
  });

  it('stops a mailbox watch', async () => {
    const urls: string[] = [];
    const client = createGoogleClient({
      clientId: 'client',
      clientSecret: 'secret',
      fetch: async (input) => {
        urls.push(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        return jsonResponse(200, {});
      },
    });
    await expect(client.stopMailbox('ya29')).resolves.toBeUndefined();
    expect(urls[0]).toContain('/users/me/stop');
  });
});
