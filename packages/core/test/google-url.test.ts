import { describe, expect, it } from 'vitest';
import {
  GMAIL_SCOPE,
  LOGIN_SCOPES,
  googleAuthorizationUrl,
  hasGmailReadonly,
} from '../src/index.ts';

const base = {
  clientId: 'client',
  redirectUri: 'http://localhost:3000/api/v1/auth/google/callback',
  state: 'state-value',
  codeChallenge: 'challenge-value',
};

describe('Google authorize URL', () => {
  it('requests identity scopes only for sign-in', () => {
    const url = new URL(
      googleAuthorizationUrl({
        ...base,
        scopes: LOGIN_SCOPES,
        accessType: 'online',
        prompt: 'select_account',
      }),
    );
    const scope = url.searchParams.get('scope') ?? '';
    expect(scope.split(' ')).toEqual([...LOGIN_SCOPES]);
    expect(scope).not.toContain('gmail');
    expect(url.searchParams.get('access_type')).toBe('online');
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-value');
    expect(url.searchParams.get('include_granted_scopes')).toBeNull();
  });

  it('requests gmail.readonly alone for mailbox consent', () => {
    const url = new URL(
      googleAuthorizationUrl({
        ...base,
        redirectUri: 'http://localhost:3000/api/v1/mailboxes/gmail/callback',
        scopes: [GMAIL_SCOPE],
        accessType: 'offline',
        prompt: 'consent',
        includeGrantedScopes: true,
      }),
    );
    expect(url.searchParams.get('scope')).toBe(GMAIL_SCOPE);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('include_granted_scopes')).toBe('true');
    expect(hasGmailReadonly([GMAIL_SCOPE])).toBe(true);
    expect(hasGmailReadonly([...LOGIN_SCOPES])).toBe(false);
  });
});
