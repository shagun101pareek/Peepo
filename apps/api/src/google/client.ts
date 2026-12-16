import { OAuth2Client } from 'google-auth-library';
import {
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  GoogleApiError,
  classifyGoogleFailure,
  googleAuthorizationUrl,
  readGoogleIdentity,
  type GoogleAuthorizeInput,
  type GoogleIdentity,
} from '@peepo/core';

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  idToken: string | null;
  scopes: string[];
}

export interface GmailProfile {
  emailAddress: string;
  historyId: string;
}

/**
 * The only object that talks to Google. Routes depend on this interface, and tests pass a fake.
 * Token responses are parsed here and never logged.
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
  revoke(token: string): Promise<void>;
}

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
    if (status !== 200) throw new GoogleApiError(classifyGoogleFailure(status, json), status);
    return readTokenSet(json, now());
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
      const { status, json } = await requestJson(
        fetchImpl,
        'https://gmail.googleapis.com/gmail/v1/users/me/profile',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      if (status !== 200) throw new GoogleApiError(classifyGoogleFailure(status, json), status);
      return readProfile(json);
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

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  body: URLSearchParams,
): Promise<{ status: number; json: unknown }> {
  return requestJson(fetchImpl, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
}

async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ status: number; json: unknown }> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    throw new GoogleApiError('transient', 0);
  }
  const json: unknown = await response.json().catch(() => undefined);
  return { status: response.status, json };
}

function readTokenSet(body: unknown, now: Date): OAuthTokenSet {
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

function readProfile(body: unknown): GmailProfile {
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
