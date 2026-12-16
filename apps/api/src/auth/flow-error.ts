import type { MailboxErrorCode, SignInErrorCode } from '@peepo/shared';

/** A browser OAuth flow failed. The code is safe to put in a redirect query string. */
export class OAuthFlowError extends Error {
  readonly code: SignInErrorCode | MailboxErrorCode;
  constructor(code: SignInErrorCode | MailboxErrorCode) {
    super('OAuth flow failed');
    this.name = 'OAuthFlowError';
    this.code = code;
  }
}
