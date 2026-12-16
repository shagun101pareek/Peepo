import type { MailboxErrorCode, MailboxStatus, SignInErrorCode } from '@peepo/shared';

const SIGN_IN_ERRORS: Record<SignInErrorCode, string> = {
  denied: 'Google did not grant access. You can try again.',
  unavailable: 'Sign-in could not be completed. Try again in a moment.',
  account: 'That email is already registered to a different Google account.',
};

const MAILBOX_ERRORS: Record<MailboxErrorCode, string> = {
  denied: 'Gmail access was not granted. Peepo only connects with read-only access.',
  unavailable: 'Gmail could not be connected. Try again in a moment.',
  in_use: 'That Gmail address is already connected to another Peepo account.',
  switch: 'Disconnect the current mailbox before connecting a different Gmail address.',
};

const STATUS_LABEL: Record<MailboxStatus, string> = {
  ACTIVE: 'Connected',
  REAUTH_REQUIRED: 'Reconnect required',
  DISCONNECTED: 'Disconnected',
  ERROR: 'Needs attention',
};

export function signInErrorMessage(code: string | undefined): string | undefined {
  if (code === 'denied' || code === 'unavailable' || code === 'account')
    return SIGN_IN_ERRORS[code];
  return undefined;
}

export function mailboxErrorMessage(code: string | undefined): string | undefined {
  if (code === 'denied' || code === 'unavailable' || code === 'in_use' || code === 'switch') {
    return MAILBOX_ERRORS[code];
  }
  return undefined;
}

export function mailboxStatusLabel(status: MailboxStatus): string {
  return STATUS_LABEL[status];
}
