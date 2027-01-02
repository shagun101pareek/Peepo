import type { Response } from 'supertest';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  GMAIL_SCOPE,
  GoogleApiError,
  SESSION_MAX_AGE_MS,
  decryptToken,
  hashSessionToken,
  openOAuthState,
  type GoogleAuthorizeInput,
  type GoogleIdentity,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { MeResponse } from '@peepo/shared';
import { createApp } from '../src/app.ts';
import type { GoogleClient, OAuthTokenSet } from '../src/google/client.ts';
import { MailboxReauthError, accessTokenForMailbox } from '../src/mailboxes/service.ts';
import { closeRedis, createRedis } from '../src/redis.ts';
import { APP_ORIGIN, authMaterial, captureLogger, integrationEnv, waitFor } from './support.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const material = authMaterial();
const env = {
  APP_ORIGIN,
  TRUST_PROXY_HOPS: 0,
  GIT_COMMIT: 'test',
  COOKIE_SECURE: false,
  GOOGLE_CLIENT_ID: material.clientId,
  BACKFILL_DAYS: 60 as const,
  BACKFILL_MODE: 'full' as const,
};
const ACCESS = 'ya29.access-token-value';
const REFRESH = '1//refresh-token-value';
const AUTH_CODE = '4/0A-auth-code-value';
const GMAIL_SCOPE_ONLY = [GMAIL_SCOPE];

class FakeGoogle implements GoogleClient {
  identities = new Map<string, GoogleIdentity>();
  exchanges = new Map<string, OAuthTokenSet | GoogleApiError>();
  profiles = new Map<string, { emailAddress: string; historyId: string }>();
  refreshResults = new Map<string, OAuthTokenSet | GoogleApiError>();
  refreshCalls = 0;
  revoked: string[] = [];
  lastAuthorize: GoogleAuthorizeInput | undefined;
  lastExchange: { code: string; codeVerifier: string; redirectUri: string } | undefined;

  authorizationUrl(input: GoogleAuthorizeInput): string {
    this.lastAuthorize = input;
    const params = new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: input.redirectUri,
      scope: input.scopes.join(' '),
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: 'S256',
      access_type: input.accessType,
      prompt: input.prompt,
    });
    if (input.includeGrantedScopes) params.set('include_granted_scopes', 'true');
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<OAuthTokenSet> {
    this.lastExchange = input;
    const result = this.exchanges.get(input.code);
    if (result === undefined) return Promise.reject(new GoogleApiError('permanent', 400));
    if (result instanceof GoogleApiError) return Promise.reject(result);
    return Promise.resolve(result);
  }

  verifyIdToken(idToken: string): Promise<GoogleIdentity> {
    const identity = this.identities.get(idToken);
    if (identity === undefined) return Promise.reject(new GoogleApiError('permanent', 401));
    return Promise.resolve(identity);
  }

  refresh(refreshToken: string): Promise<OAuthTokenSet> {
    this.refreshCalls += 1;
    const result = this.refreshResults.get(refreshToken);
    if (result === undefined) return Promise.reject(new GoogleApiError('permanent', 400));
    if (result instanceof GoogleApiError) return Promise.reject(result);
    return Promise.resolve(result);
  }

  gmailProfile(accessToken: string) {
    const profile = this.profiles.get(accessToken);
    if (profile === undefined) return Promise.reject(new GoogleApiError('permanent', 401));
    return Promise.resolve(profile);
  }

  async revoke(token: string): Promise<void> {
    this.revoked.push(token);
  }

  listMessages(): Promise<never> {
    return Promise.reject(new GoogleApiError('permanent', 500));
  }

  getMessageMetadata(): Promise<never> {
    return Promise.reject(new GoogleApiError('permanent', 500));
  }

  getMessageContent(): Promise<never> {
    return Promise.reject(new GoogleApiError('permanent', 500));
  }

  listHistory(): Promise<never> {
    return Promise.reject(new GoogleApiError('permanent', 500));
  }

  watchMailbox(): Promise<never> {
    return Promise.reject(new GoogleApiError('permanent', 500));
  }

  stopMailbox(): Promise<void> {
    return Promise.resolve();
  }
}

function setCookies(res: Response): string[] {
  const raw = res.headers['set-cookie'];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function cookieValue(res: Response, name: string): string | undefined {
  for (const line of setCookies(res)) {
    const pair = line.split(';', 1)[0] ?? '';
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq) === name) return decodeURIComponent(pair.slice(eq + 1));
  }
  return undefined;
}

function locationPath(res: Response): string {
  const value = res.headers['location'];
  if (typeof value !== 'string') throw new Error('missing redirect');
  const url = new URL(value, 'http://127.0.0.1');
  return `${url.pathname}${url.search}`;
}

describe('Google sign-in and Gmail connect', () => {
  const db = createPrismaClient({ databaseUrl, maxConnections: 2 });
  const { logger, output } = captureLogger();
  const redis = createRedis(redisUrl, logger);
  let clock = new Date('2026-06-01T12:00:00.000Z');

  beforeAll(async () => {
    await waitFor(() => redis.status === 'ready');
  });
  beforeEach(async () => {
    clock = new Date('2026-06-01T12:00:00.000Z');
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
  });
  afterAll(async () => {
    await closeRedis(redis);
    await db.$disconnect();
  });

  function build(google: FakeGoogle) {
    return createApp({
      env,
      logger,
      db,
      redis,
      google,
      tokenKeys: material.tokenKeys,
      oauthSecret: material.oauthSecret,
      now: () => clock,
    });
  }

  function identity(sub: string, email: string, name = 'Ada Lovelace'): GoogleIdentity {
    return { sub, email, name, avatarUrl: null };
  }

  async function signIn(google: FakeGoogle, person: GoogleIdentity, code = `login-${person.sub}`) {
    const app = build(google);
    google.identities.set(`id-${person.sub}`, person);
    google.exchanges.set(code, {
      accessToken: `login-access-${person.sub}`,
      refreshToken: null,
      idToken: `id-${person.sub}`,
      expiresAt: null,
      scopes: ['openid', 'email', 'profile'],
    });
    const start = await request(app).get('/api/v1/auth/google/start');
    const oauth = cookieValue(start, 'peepo_oauth');
    const state = new URL(
      start.headers['location'] ?? '',
      'https://accounts.google.com',
    ).searchParams.get('state');
    const callback = await request(app)
      .get('/api/v1/auth/google/callback')
      .query({ code, state })
      .set('Cookie', `peepo_oauth=${oauth ?? ''}`);
    return { app, start, callback, session: cookieValue(callback, 'peepo_session'), oauth, state };
  }

  async function connectGmail(
    app: ReturnType<typeof build>,
    google: FakeGoogle,
    session: string,
    options: { code?: string; email: string; refreshToken?: string | null; scopes?: string[] },
  ) {
    const code = options.code ?? AUTH_CODE;
    const accessToken = `${ACCESS}-${options.email}`;
    google.exchanges.set(code, {
      accessToken,
      refreshToken:
        options.refreshToken === undefined ? `${REFRESH}-${options.email}` : options.refreshToken,
      idToken: null,
      expiresAt: new Date(clock.getTime() + 3_600_000),
      scopes: options.scopes ?? GMAIL_SCOPE_ONLY,
    });
    google.profiles.set(accessToken, { emailAddress: options.email, historyId: '100' });
    const start = await request(app)
      .get('/api/v1/mailboxes/gmail/connect')
      .set('Cookie', `peepo_session=${session}`);
    const oauth = cookieValue(start, 'peepo_oauth');
    const state = new URL(
      start.headers['location'] ?? '',
      'https://accounts.google.com',
    ).searchParams.get('state');
    const callback = await request(app)
      .get('/api/v1/mailboxes/gmail/callback')
      .query({ code, state })
      .set('Cookie', `peepo_session=${session}; peepo_oauth=${oauth ?? ''}`);
    return { start, callback };
  }

  it('creates a session for a new Google account and returns that account from /me', async () => {
    const google = new FakeGoogle();
    const { app, start, callback, session, oauth } = await signIn(
      google,
      identity('sub-1', 'ada@gmail.com'),
    );
    const authorize = new URL(start.headers['location'] ?? '');
    expect(authorize.searchParams.get('scope')).toBe('openid email profile');
    expect(authorize.searchParams.get('scope')).not.toContain('gmail');
    expect(authorize.searchParams.get('access_type')).toBe('online');
    expect(authorize.searchParams.get('prompt')).toBe('select_account');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      `${APP_ORIGIN}/api/v1/auth/google/callback`,
    );
    expect(google.lastAuthorize?.includeGrantedScopes).toBeUndefined();
    const opened = openOAuthState(
      oauth ?? '',
      material.oauthSecret,
      { purpose: 'login' },
      clock.getTime(),
    );
    expect(google.lastExchange?.codeVerifier).toBe(opened.codeVerifier);

    const sessionLine = setCookies(callback).find((line) => line.startsWith('peepo_session='));
    expect(sessionLine).toContain('HttpOnly');
    expect(sessionLine).toContain('SameSite=Lax');
    expect(sessionLine?.toLowerCase()).not.toContain('domain=');
    expect(sessionLine).not.toMatch(/;\s*Secure(?:;|$)/);
    expect(locationPath(callback)).toBe('/mailboxes');

    const me = await request(app)
      .get('/api/v1/me')
      .set('Cookie', `peepo_session=${session ?? ''}`);
    const body = MeResponse.parse(me.body);
    expect(me.status).toBe(200);
    expect(body.email).toBe('ada@gmail.com');
    expect(body.name).toBe('Ada Lovelace');
    expect(body.mailboxes).toEqual([]);
    const hash = hashSessionToken(session ?? '');
    const row = await db.session.findUnique({ where: { tokenHash: hash ?? '' } });
    expect(row?.userId).toBe(body.id);
    expect(row?.tokenHash).not.toBe(session);
  });

  it('updates the same user on a later sign-in and refuses an email owned by someone else', async () => {
    const google = new FakeGoogle();
    const first = await signIn(google, identity('sub-1', 'ada@gmail.com', 'Ada'));
    const again = await signIn(google, identity('sub-1', 'ada@gmail.com', 'Ada L.'), 'login-again');
    const me = await request(again.app)
      .get('/api/v1/me')
      .set('Cookie', `peepo_session=${again.session ?? ''}`);
    const firstMe = await request(first.app)
      .get('/api/v1/me')
      .set('Cookie', `peepo_session=${first.session ?? ''}`);
    expect(me.body.id).toBe(firstMe.body.id);
    expect(me.body.name).toBe('Ada L.');

    const conflict = await signIn(google, identity('sub-2', 'ada@gmail.com', 'Other'));
    expect(locationPath(conflict.callback)).toBe('/sign-in?error=account');
    expect(cookieValue(conflict.callback, 'peepo_session')).toBeUndefined();
    expect(await db.user.count()).toBe(1);
  });

  it('redirects sign-in failures without creating a user', async () => {
    const google = new FakeGoogle();
    const app = build(google);
    const start = await request(app).get('/api/v1/auth/google/start');
    const oauth = cookieValue(start, 'peepo_oauth');
    const denied = await request(app)
      .get('/api/v1/auth/google/callback')
      .query({ error: 'access_denied' })
      .set('Cookie', `peepo_oauth=${oauth ?? ''}`);
    expect(locationPath(denied)).toBe('/sign-in?error=denied');

    const mismatched = await request(app)
      .get('/api/v1/auth/google/callback')
      .query({ code: AUTH_CODE, state: 'not-the-state' })
      .set(
        'Cookie',
        `peepo_oauth=${cookieValue(await request(app).get('/api/v1/auth/google/start'), 'peepo_oauth') ?? ''}`,
      );
    expect(locationPath(mismatched)).toBe('/sign-in?error=unavailable');

    const started = await request(app).get('/api/v1/auth/google/start');
    const startedState = new URL(
      started.headers['location'] ?? '',
      'https://accounts.google.com',
    ).searchParams.get('state');
    google.exchanges.set('broken-code', new GoogleApiError('permanent', 400));
    const broken = await request(app)
      .get('/api/v1/auth/google/callback')
      .query({ code: 'broken-code', state: startedState })
      .set('Cookie', `peepo_oauth=${cookieValue(started, 'peepo_oauth') ?? ''}`);
    expect(locationPath(broken)).toBe('/sign-in?error=unavailable');
    expect(await db.user.count()).toBe(0);
  });

  it('rejects an expired OAuth cookie, an expired session, and a revoked session', async () => {
    const google = new FakeGoogle();
    const app = build(google);
    const start = await request(app).get('/api/v1/auth/google/start');
    const state = new URL(
      start.headers['location'] ?? '',
      'https://accounts.google.com',
    ).searchParams.get('state');
    google.exchanges.set(AUTH_CODE, {
      accessToken: 'login-access',
      refreshToken: null,
      idToken: 'id-sub-1',
      expiresAt: null,
      scopes: ['openid', 'email', 'profile'],
    });
    google.identities.set('id-sub-1', identity('sub-1', 'ada@gmail.com'));
    clock = new Date(clock.getTime() + 11 * 60 * 1000);
    const expiredOauth = await request(app)
      .get('/api/v1/auth/google/callback')
      .query({ code: AUTH_CODE, state })
      .set('Cookie', `peepo_oauth=${cookieValue(start, 'peepo_oauth') ?? ''}`);
    expect(locationPath(expiredOauth)).toBe('/sign-in?error=unavailable');
    expect(google.lastExchange).toBeUndefined();

    clock = new Date('2026-06-01T12:00:00.000Z');
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    const hash = hashSessionToken(signed.session ?? '');
    await db.session.update({
      where: { tokenHash: hash ?? '' },
      data: { expiresAt: new Date(clock.getTime() - 1000) },
    });
    const expired = await request(signed.app)
      .get('/api/v1/me')
      .set('Cookie', `peepo_session=${signed.session ?? ''}`);
    expect(expired.status).toBe(401);

    const live = await signIn(google, identity('sub-1', 'ada@gmail.com'), 'login-live');
    await db.session.update({
      where: { tokenHash: hashSessionToken(live.session ?? '') ?? '' },
      data: { lastUsedAt: new Date(clock.getTime() - 25 * 60 * 60 * 1000) },
    });
    const slid = await request(live.app)
      .get('/api/v1/me')
      .set('Cookie', `peepo_session=${live.session ?? ''}`);
    expect(slid.status).toBe(200);
    expect(cookieValue(slid, 'peepo_session')).toBe(live.session);
    const extended = await db.session.findUnique({
      where: { tokenHash: hashSessionToken(live.session ?? '') ?? '' },
    });
    expect(extended?.expiresAt.getTime()).toBe(clock.getTime() + SESSION_MAX_AGE_MS);

    const logout = await request(live.app)
      .post('/api/v1/auth/logout')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', `peepo_session=${live.session ?? ''}`);
    expect(logout.status).toBe(204);
    const after = await request(live.app)
      .get('/api/v1/me')
      .set('Cookie', `peepo_session=${live.session ?? ''}`);
    expect(after.status).toBe(401);
    const again = await request(live.app).post('/api/v1/auth/logout').set('Origin', APP_ORIGIN);
    expect(again.status).toBe(204);
  });

  it('refuses logout without an Origin header and refuses /me without a session', async () => {
    const google = new FakeGoogle();
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    const refused = await request(signed.app)
      .post('/api/v1/auth/logout')
      .set('Cookie', `peepo_session=${signed.session ?? ''}`);
    expect(refused.status).toBe(403);
    const me = await request(signed.app)
      .get('/api/v1/me')
      .set('Cookie', `peepo_session=${signed.session ?? ''}`);
    expect(me.status).toBe(200);
    expect((await request(signed.app).get('/api/v1/me')).status).toBe(401);
    expect((await request(signed.app).get('/api/v1/mailboxes')).status).toBe(401);
  });

  it('stores encrypted Gmail tokens and never puts them in the API response or the logs', async () => {
    const google = new FakeGoogle();
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    const connected = await connectGmail(signed.app, google, signed.session ?? '', {
      email: 'ada@gmail.com',
    });
    const authorize = new URL(connected.start.headers['location'] ?? '');
    expect(authorize.searchParams.get('scope')).toBe(GMAIL_SCOPE);
    expect(authorize.searchParams.get('access_type')).toBe('offline');
    expect(authorize.searchParams.get('prompt')).toBe('consent');
    expect(authorize.searchParams.get('include_granted_scopes')).toBe('true');
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      `${APP_ORIGIN}/api/v1/mailboxes/gmail/callback`,
    );
    expect(locationPath(connected.callback)).toBe('/mailboxes');

    const row = await db.mailboxConnection.findFirstOrThrow();
    const refreshPlain = decryptToken(
      Buffer.from(row.refreshTokenEnc ?? new Uint8Array()),
      row.tokenKeyVersion,
      row.id,
      material.tokenKeys,
    );
    expect(refreshPlain).toBe(`${REFRESH}-ada@gmail.com`);
    expect(Buffer.from(row.refreshTokenEnc ?? new Uint8Array()).toString('utf8')).not.toContain(
      REFRESH,
    );
    expect(row.syncCursor).toBe('100');
    expect(row.backfillDays).toBe(60);
    expect(row.backfillCompletedAt).toBeNull();
    expect(row.status).toBe('ACTIVE');

    const list = await request(signed.app)
      .get('/api/v1/mailboxes')
      .set('Cookie', `peepo_session=${signed.session ?? ''}`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('Token');
    expect(JSON.stringify(list.body)).not.toContain(REFRESH);
    expect(list.body[0].emailAddress).toBe('ada@gmail.com');
    expect(list.body[0].backfill.state).toBe('running');

    const logged = output();
    for (const secret of [ACCESS, REFRESH, AUTH_CODE]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('revokes a grant that lacks gmail.readonly and stores nothing', async () => {
    const google = new FakeGoogle();
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    const connected = await connectGmail(signed.app, google, signed.session ?? '', {
      email: 'ada@gmail.com',
      scopes: ['openid', 'email'],
    });
    expect(locationPath(connected.callback)).toBe('/mailboxes?error=denied');
    expect(google.revoked).toContain(`${REFRESH}-ada@gmail.com`);
    expect(await db.mailboxConnection.count()).toBe(0);
  });

  it('does not re-import on reconnect when syncCursor exists and backfill completed', async () => {
    const google = new FakeGoogle();
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    await connectGmail(signed.app, google, signed.session ?? '', { email: 'ada@gmail.com' });
    const row = await db.mailboxConnection.findFirstOrThrow();
    expect(row.syncCursor).toBe('100');
    await db.mailboxConnection.update({
      where: { id: row.id },
      data: {
        backfillCompletedAt: clock,
        backfillPass: null,
        backfillPageToken: null,
        syncState: 'IDLE',
      },
    });

    const again = await connectGmail(signed.app, google, signed.session ?? '', {
      email: 'ada@gmail.com',
      code: 'code-reconnect-complete',
      refreshToken: null,
    });
    expect(locationPath(again.callback)).toBe('/mailboxes');
    const after = await db.mailboxConnection.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.syncCursor).toBe('100');
    expect(after.backfillCompletedAt?.toISOString()).toBe(clock.toISOString());
    expect(after.backfillPass).toBeNull();
    expect(after.status).toBe('ACTIVE');
  });

  it('restarts import via POST /import and purges emails on disconnect', async () => {
    const google = new FakeGoogle();
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    await connectGmail(signed.app, google, signed.session ?? '', { email: 'ada@gmail.com' });
    const row = await db.mailboxConnection.findFirstOrThrow();
    await db.emailMessage.create({
      data: {
        userId: row.userId,
        mailboxId: row.id,
        providerMessageId: 'msg-1',
        providerThreadId: 'thr-1',
        status: 'PENDING',
      },
    });

    const other = await signIn(google, identity('sub-2', 'grace@gmail.com'));
    const forbidden = await request(other.app)
      .post(`/api/v1/mailboxes/${row.id}/import`)
      .set('Cookie', `peepo_session=${other.session ?? ''}`)
      .set('Origin', APP_ORIGIN)
      .send({ days: 30 });
    expect(forbidden.status).toBe(404);

    const restarted = await request(signed.app)
      .post(`/api/v1/mailboxes/${row.id}/import`)
      .set('Cookie', `peepo_session=${signed.session ?? ''}`)
      .set('Origin', APP_ORIGIN)
      .send({ days: 30 });
    expect(restarted.status).toBe(202);
    expect(restarted.body.mailbox.backfill.days).toBe(30);
    expect(restarted.body.mailbox.backfill.state).toBe('running');
    expect(
      (await db.mailboxConnection.findUniqueOrThrow({ where: { id: row.id } })).backfillDays,
    ).toBe(30);

    const purged = await request(signed.app)
      .delete(`/api/v1/mailboxes/${row.id}?purge=true`)
      .set('Cookie', `peepo_session=${signed.session ?? ''}`)
      .set('Origin', APP_ORIGIN);
    expect(purged.status).toBe(204);
    expect(await db.emailMessage.count({ where: { mailboxId: row.id } })).toBe(0);
    expect((await db.mailboxConnection.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      'DISCONNECTED',
    );
  });

  it('keeps one mailbox per user and per Gmail address', async () => {
    const google = new FakeGoogle();
    const ada = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    await connectGmail(ada.app, google, ada.session ?? '', {
      email: 'ada@gmail.com',
      code: 'code-ada',
    });
    const adaRow = await db.mailboxConnection.findFirstOrThrow();
    const adaRefresh = Buffer.from(adaRow.refreshTokenEnc ?? new Uint8Array());

    const switched = await connectGmail(ada.app, google, ada.session ?? '', {
      email: 'other@gmail.com',
      code: 'code-switch',
    });
    expect(locationPath(switched.callback)).toBe('/mailboxes?error=switch');
    const stillAda = await db.mailboxConnection.findFirstOrThrow();
    expect(stillAda.emailAddress).toBe('ada@gmail.com');
    expect(Buffer.from(stillAda.refreshTokenEnc ?? new Uint8Array()).equals(adaRefresh)).toBe(true);

    const grace = await signIn(google, identity('sub-2', 'grace@gmail.com'));
    const taken = await connectGmail(grace.app, google, grace.session ?? '', {
      email: 'ada@gmail.com',
      code: 'code-taken',
      refreshToken: '1//attacker-refresh',
    });
    expect(locationPath(taken.callback)).toBe('/mailboxes?error=in_use');
    expect(google.revoked).toContain('1//attacker-refresh');
    expect(google.revoked).not.toContain(`${REFRESH}-ada@gmail.com`);
    const owner = await db.mailboxConnection.findFirstOrThrow();
    expect(owner.userId).toBe(adaRow.userId);
    expect(owner.status).toBe('ACTIVE');
    expect(await db.mailboxConnection.count()).toBe(1);

    const same = await connectGmail(ada.app, google, ada.session ?? '', {
      email: 'ada@gmail.com',
      code: 'code-reconnect',
      refreshToken: null,
    });
    expect(locationPath(same.callback)).toBe('/mailboxes');
    const reconnected = await db.mailboxConnection.findFirstOrThrow();
    expect(reconnected.id).toBe(adaRow.id);
    const kept = decryptToken(
      Buffer.from(reconnected.refreshTokenEnc ?? new Uint8Array()),
      reconnected.tokenKeyVersion,
      reconnected.id,
      material.tokenKeys,
    );
    expect(kept).toBe(`${REFRESH}-ada@gmail.com`);

    const missing = await request(grace.app)
      .get(`/api/v1/mailboxes/${adaRow.id}`)
      .set('Cookie', `peepo_session=${grace.session ?? ''}`);
    expect(missing.status).toBe(404);
    const badId = await request(ada.app)
      .get('/api/v1/mailboxes/not-a-uuid')
      .set('Cookie', `peepo_session=${ada.session ?? ''}`);
    expect(badId.status).toBe(404);
  });

  it('refreshes an access token, stops on invalid_grant, and leaves the mailbox active on a rate limit', async () => {
    const google = new FakeGoogle();
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    await connectGmail(signed.app, google, signed.session ?? '', { email: 'ada@gmail.com' });
    const row = await db.mailboxConnection.findFirstOrThrow();
    const deps = {
      db,
      google,
      tokenKeys: material.tokenKeys,
      logger,
      now: () => clock,
    };
    const fresh = await accessTokenForMailbox(deps, row.userId, row.id);
    expect(fresh).toBe(`${ACCESS}-ada@gmail.com`);
    expect(google.refreshCalls).toBe(0);

    await db.mailboxConnection.update({
      where: { id: row.id },
      data: { accessTokenExpiresAt: new Date(clock.getTime() + 30_000) },
    });
    google.refreshResults.set(`${REFRESH}-ada@gmail.com`, {
      accessToken: 'ya29.refreshed-access',
      refreshToken: null,
      idToken: null,
      expiresAt: new Date(clock.getTime() + 3_600_000),
      scopes: GMAIL_SCOPE_ONLY,
    });
    await expect(accessTokenForMailbox(deps, row.userId, row.id)).resolves.toBe(
      'ya29.refreshed-access',
    );
    const saved = await db.mailboxConnection.findFirstOrThrow();
    expect(
      decryptToken(
        Buffer.from(saved.accessTokenEnc ?? new Uint8Array()),
        saved.tokenKeyVersion,
        saved.id,
        material.tokenKeys,
      ),
    ).toBe('ya29.refreshed-access');
    expect(saved.status).toBe('ACTIVE');

    await db.mailboxConnection.update({
      where: { id: row.id },
      data: { accessTokenExpiresAt: new Date(clock.getTime() - 1000) },
    });
    google.refreshResults.set(`${REFRESH}-ada@gmail.com`, new GoogleApiError('rate_limited', 429));
    await expect(accessTokenForMailbox(deps, row.userId, row.id)).rejects.toMatchObject({
      kind: 'rate_limited',
    });
    expect((await db.mailboxConnection.findFirstOrThrow()).status).toBe('ACTIVE');

    const callsAfterLimit = google.refreshCalls;
    google.refreshResults.set(`${REFRESH}-ada@gmail.com`, new GoogleApiError('invalid_grant', 400));
    await expect(accessTokenForMailbox(deps, row.userId, row.id)).rejects.toBeInstanceOf(
      MailboxReauthError,
    );
    const revoked = await db.mailboxConnection.findFirstOrThrow();
    expect(revoked.status).toBe('REAUTH_REQUIRED');
    expect(revoked.accessTokenEnc).toBeNull();
    expect(revoked.refreshTokenEnc).toBeNull();
    expect(revoked.lastErrorCode).toBe('invalid_grant');
    await expect(accessTokenForMailbox(deps, row.userId, row.id)).rejects.toBeInstanceOf(
      MailboxReauthError,
    );
    expect(google.refreshCalls).toBe(callsAfterLimit + 1);
    expect(output()).not.toContain(REFRESH);
  });

  it('marks an unreadable token for reconnect and disconnects without leaving ciphertext', async () => {
    const google = new FakeGoogle();
    const signed = await signIn(google, identity('sub-1', 'ada@gmail.com'));
    await connectGmail(signed.app, google, signed.session ?? '', { email: 'ada@gmail.com' });
    const row = await db.mailboxConnection.findFirstOrThrow();
    await db.mailboxConnection.update({
      where: { id: row.id },
      data: {
        accessTokenExpiresAt: new Date(clock.getTime() - 1000),
        refreshTokenEnc: Buffer.alloc(48, 9),
      },
    });
    const deps = { db, google, tokenKeys: material.tokenKeys, logger, now: () => clock };
    await expect(accessTokenForMailbox(deps, row.userId, row.id)).rejects.toBeInstanceOf(
      MailboxReauthError,
    );
    const broken = await db.mailboxConnection.findFirstOrThrow();
    expect(broken.status).toBe('REAUTH_REQUIRED');
    expect(broken.lastErrorCode).toBe('token_unreadable');
    expect(google.refreshCalls).toBe(0);

    await connectGmail(signed.app, google, signed.session ?? '', {
      email: 'ada@gmail.com',
      code: 'code-fix',
    });
    const fixed = await db.mailboxConnection.findFirstOrThrow();
    expect(fixed.status).toBe('ACTIVE');
    const removed = await request(signed.app)
      .delete(`/api/v1/mailboxes/${fixed.id}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', `peepo_session=${signed.session ?? ''}`);
    expect(removed.status).toBe(204);
    const gone = await db.mailboxConnection.findFirstOrThrow();
    expect(gone.status).toBe('DISCONNECTED');
    expect(gone.refreshTokenEnc).toBeNull();
    expect(gone.accessTokenEnc).toBeNull();
    expect(google.revoked).toContain(`${REFRESH}-ada@gmail.com`);

    const moved = await connectGmail(signed.app, google, signed.session ?? '', {
      email: 'ada.moved@gmail.com',
      code: 'code-moved',
    });
    expect(locationPath(moved.callback)).toBe('/mailboxes');
    const next = await db.mailboxConnection.findFirstOrThrow();
    expect(next.id).toBe(fixed.id);
    expect(next.emailAddress).toBe('ada.moved@gmail.com');
    expect(next.status).toBe('ACTIVE');
  });

  it('sends an anonymous Gmail connect back to sign-in', async () => {
    const google = new FakeGoogle();
    const app = build(google);
    const res = await request(app).get('/api/v1/mailboxes/gmail/connect');
    expect(locationPath(res)).toBe('/sign-in');
    expect(google.lastAuthorize).toBeUndefined();
  });
});
