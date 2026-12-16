/**
 * Google OAuth authorize URL. Sign-in and Gmail consent are built here so the scopes cannot
 * drift between the two flows (ARCHITECTURE.md §3).
 */

export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

/** Identity only. This flow must not request mailbox access. */
export const LOGIN_SCOPES = ['openid', 'email', 'profile'] as const;

/** The only Gmail scope Peepo requests. */
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

export function hasGmailReadonly(scopes: readonly string[]): boolean {
  return scopes.includes(GMAIL_SCOPE);
}

export interface GoogleAuthorizeInput {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes: readonly string[];
  accessType: 'online' | 'offline';
  prompt: 'select_account' | 'consent';
  includeGrantedScopes?: boolean;
}

export function googleAuthorizationUrl(input: GoogleAuthorizeInput): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: input.scopes.join(' '),
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: 'S256',
    access_type: input.accessType,
    prompt: input.prompt,
  });
  if (input.includeGrantedScopes) params.set('include_granted_scopes', 'true');
  return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
}

export function loginRedirectUri(appOrigin: string): string {
  return `${appOrigin}/api/v1/auth/google/callback`;
}

export function gmailRedirectUri(appOrigin: string): string {
  return `${appOrigin}/api/v1/mailboxes/gmail/callback`;
}
