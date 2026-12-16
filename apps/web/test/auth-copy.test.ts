import { describe, expect, it } from 'vitest';
import { mailboxErrorMessage, mailboxStatusLabel, signInErrorMessage } from '../lib/auth-copy.ts';

describe('auth copy', () => {
  it('maps the sign-in and mailbox codes the API puts in redirects', () => {
    expect(signInErrorMessage('denied')).toMatch(/did not grant/);
    expect(signInErrorMessage('account')).toMatch(/different Google account/);
    expect(signInErrorMessage('access_denied')).toBeUndefined();
    expect(mailboxErrorMessage('in_use')).toMatch(/another Peepo account/);
    expect(mailboxErrorMessage('switch')).toMatch(/Disconnect/);
    expect(mailboxErrorMessage('raw google error')).toBeUndefined();
  });

  it('labels every mailbox status', () => {
    expect(mailboxStatusLabel('REAUTH_REQUIRED')).toBe('Reconnect required');
    expect(mailboxStatusLabel('DISCONNECTED')).toBe('Disconnected');
  });
});
