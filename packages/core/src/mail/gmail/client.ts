import { OAuth2Client } from 'google-auth-library';
import {
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  googleAuthorizationUrl,
  type GoogleAuthorizeInput,
} from '../../auth/google-url.ts';
import { readGoogleIdentity, type GoogleIdentity } from '../../auth/identity.ts';
import { GoogleApiError } from '../google-error.ts';
import { postForm, requestJson, throwIfNotOk } from './http.ts';
import type {
  GmailListResult,
  GmailListedMessage,
  GmailMessageMetadata,
  GmailProfile,
  OAuthTokenSet,
} from './types.ts';

/**
 * The only object that talks to Google. Routes and workers depend on this interface;
 * tests pass a fake. Token and email content responses are parsed here and never logged.
 */
export interface GoogleClient {
  authorizationUrl(input: GoogleAuthorizeInput): string;
  exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<OAuthTokenSet>;
  verifyIdToken(idToken: string): Promise<GoogleIdentity>;
  refresh(refreshToken: string): Promise<OAuthTokenSet>;
  gmailProfile(accessToken: string): Promise<GmailProfile>;
  listMessages(
    accessToken: string,
    input: { q: string; pageToken?: string | null; maxResults?: number },
  ): Promise<GmailListResult>;
  getMessageMetadata(accessToken: string, messageId: string): Promise<GmailMessageMetadata>;
  revoke(token: string): Promise<void>;
}

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const METADATA_HEADERS = [
  'From',
  'To',
  'Subject',
  'Date',
  'List-Unsubscribe',
  'Auto-Submitted',
] as const;

export function createGoogleClient(options: {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: () => Date;
}): GoogleClient {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const oauth = new OAuth2Client({
    clientId: options.clientId,
    clientSecret: options.clientSecret,
  });

  async function tokenRequest(body: URLSearchParams): Promise<OAuthTokenSet> {
    const { status, json } = await postForm(fetchImpl, GOOGLE_TOKEN_URL, body);
    throwIfNotOk(status, json);
    return readTokenSet(json, now());
  }

  function bearer(accessToken: string): Record<string, string> {
    return { Authorization: `Bearer ${accessToken}` };
  }

  return {
    authorizationUrl: googleAuthorizationUrl,

    exchangeCode({ code, codeVerifier, redirectUri }) {
      return tokenRequest(
        new URLSearchParams({
          code,
          code_verifier: codeVerifier,
          client_id: options.clientId,
          client_secret: options.clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      );
    },

    async verifyIdToken(idToken) {
      let claims: object | undefined;
      try {
        const ticket = await oauth.verifyIdToken({ idToken, audience: options.clientId });
        claims = ticket.getPayload();
      } catch {
        throw new GoogleApiError('permanent', 401);
      }
      const identity = readGoogleIdentity(claims);
      if (!identity) throw new GoogleApiError('permanent', 401);
      return identity;
    },

    refresh(refreshToken) {
      return tokenRequest(
        new URLSearchParams({
          refresh_token: refreshToken,
          client_id: options.clientId,
          client_secret: options.clientSecret,
          grant_type: 'refresh_token',
        }),
      );
    },

    async gmailProfile(accessToken) {
      const { status, json } = await requestJson(fetchImpl, `${GMAIL_API}/profile`, {
        headers: bearer(accessToken),
      });
      throwIfNotOk(status, json);
      return readProfile(json);
    },

    async listMessages(accessToken, input) {
      const params = new URLSearchParams({
        q: input.q,
        maxResults: String(input.maxResults ?? 100),
      });
      if (input.pageToken) params.set('pageToken', input.pageToken);
      const { status, json } = await requestJson(
        fetchImpl,
        `${GMAIL_API}/messages?${params.toString()}`,
        { headers: bearer(accessToken) },
      );
      throwIfNotOk(status, json);
      return readListResult(json);
    },

    async getMessageMetadata(accessToken, messageId) {
      const params = new URLSearchParams({ format: 'metadata' });
      for (const header of METADATA_HEADERS) params.append('metadataHeaders', header);
      const { status, json } = await requestJson(
        fetchImpl,
        `${GMAIL_API}/messages/${encodeURIComponent(messageId)}?${params.toString()}`,
        { headers: bearer(accessToken) },
      );
      throwIfNotOk(status, json);
      return readMessageMetadata(json);
    },

    async revoke(token) {
      try {
        await fetchImpl(GOOGLE_REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token }),
        });
      } catch {
        // Revocation is best effort. The local tokens are deleted either way.
      }
    },
  };
}

export function readTokenSet(body: unknown, now: Date): OAuthTokenSet {
  if (typeof body !== 'object' || body === null) throw new GoogleApiError('permanent', 200);
  const record = body as Record<string, unknown>;
  const accessToken = record['access_token'];
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new GoogleApiError('permanent', 200);
  }
  const refreshToken = record['refresh_token'];
  const idToken = record['id_token'];
  const expiresIn = record['expires_in'];
  const scope = record['scope'];
  return {
    accessToken,
    refreshToken: typeof refreshToken === 'string' && refreshToken.length > 0 ? refreshToken : null,
    idToken: typeof idToken === 'string' && idToken.length > 0 ? idToken : null,
    expiresAt: typeof expiresIn === 'number' ? new Date(now.getTime() + expiresIn * 1000) : null,
    scopes: typeof scope === 'string' ? scope.split(' ').filter((part) => part.length > 0) : [],
  };
}

export function readProfile(body: unknown): GmailProfile {
  if (typeof body !== 'object' || body === null) throw new GoogleApiError('permanent', 200);
  const record = body as Record<string, unknown>;
  const emailAddress = record['emailAddress'];
  const historyId = record['historyId'];
  if (typeof emailAddress !== 'string' || !emailAddress.includes('@')) {
    throw new GoogleApiError('permanent', 200);
  }
  if (typeof historyId !== 'string' || historyId.length === 0) {
    throw new GoogleApiError('permanent', 200);
  }
  return { emailAddress: emailAddress.toLowerCase(), historyId };
}

export function readListResult(body: unknown): GmailListResult {
  if (typeof body !== 'object' || body === null) throw new GoogleApiError('permanent', 200);
  const record = body as Record<string, unknown>;
  const raw = record['messages'];
  const messages: GmailListedMessage[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'object' || item === null) continue;
      const row = item as Record<string, unknown>;
      const id = row['id'];
      const threadId = row['threadId'];
      if (
        typeof id === 'string' &&
        id.length > 0 &&
        typeof threadId === 'string' &&
        threadId.length > 0
      ) {
        messages.push({ id, threadId });
      }
    }
  }
  const next = record['nextPageToken'];
  return {
    messages,
    nextPageToken: typeof next === 'string' && next.length > 0 ? next : null,
  };
}

export function readMessageMetadata(body: unknown): GmailMessageMetadata {
  if (typeof body !== 'object' || body === null) throw new GoogleApiError('permanent', 200);
  const record = body as Record<string, unknown>;
  const id = record['id'];
  const threadId = record['threadId'];
  if (typeof id !== 'string' || id.length === 0) throw new GoogleApiError('permanent', 200);
  if (typeof threadId !== 'string' || threadId.length === 0) {
    throw new GoogleApiError('permanent', 200);
  }
  const labelIds = Array.isArray(record['labelIds'])
    ? record['labelIds'].filter((v): v is string => typeof v === 'string')
    : [];
  const snippet = record['snippet'];
  const internalDate = record['internalDate'];
  const payload = record['payload'];
  const headerMap = readHeaderMap(payload);
  return {
    id,
    threadId,
    labelIds,
    snippet: typeof snippet === 'string' ? snippet : null,
    internalDate:
      typeof internalDate === 'string' && /^\d+$/.test(internalDate)
        ? new Date(Number(internalDate))
        : null,
    headers: {
      from: headerMap.get('from') ?? null,
      to: headerMap.get('to') ?? null,
      subject: headerMap.get('subject') ?? null,
      date: headerMap.get('date') ?? null,
      listUnsubscribe: headerMap.get('list-unsubscribe') ?? null,
      autoSubmitted: headerMap.get('auto-submitted') ?? null,
    },
  };
}

function readHeaderMap(payload: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (typeof payload !== 'object' || payload === null) return map;
  const headers = (payload as Record<string, unknown>)['headers'];
  if (!Array.isArray(headers)) return map;
  for (const header of headers) {
    if (typeof header !== 'object' || header === null) continue;
    const row = header as Record<string, unknown>;
    const name = row['name'];
    const value = row['value'];
    if (typeof name === 'string' && typeof value === 'string') {
      map.set(name.toLowerCase(), value);
    }
  }
  return map;
}
