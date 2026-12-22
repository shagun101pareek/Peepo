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

export interface GmailListedMessage {
  id: string;
  threadId: string;
}

export interface GmailListResult {
  messages: GmailListedMessage[];
  nextPageToken: string | null;
}

export interface GmailMessageMetadata {
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string | null;
  internalDate: Date | null;
  headers: {
    from: string | null;
    to: string | null;
    subject: string | null;
    date: string | null;
    listUnsubscribe: string | null;
    autoSubmitted: string | null;
  };
}

export type BackfillPass = 'A' | 'B';

/** Query `historyTypes` values for `users.history.list`. */
export const GMAIL_HISTORY_TYPES = [
  'messageAdded',
  'messageDeleted',
  'labelAdded',
  'labelRemoved',
] as const;
export type GmailHistoryType = (typeof GMAIL_HISTORY_TYPES)[number];

/** Message stub returned inside history records. Typically only id and threadId. */
export interface GmailHistoryMessage {
  id: string;
  threadId: string;
  labelIds: string[];
}

export interface GmailHistoryMessageAdded {
  message: GmailHistoryMessage;
}

export interface GmailHistoryMessageDeleted {
  message: GmailHistoryMessage;
}

export interface GmailHistoryLabelChange {
  message: GmailHistoryMessage;
  labelIds: string[];
}

/**
 * One `users.history.list` record. Typed arrays are the source of truth;
 * `messages` is ignored because it duplicates those fields.
 */
export interface GmailHistoryRecord {
  id: string;
  messagesAdded: GmailHistoryMessageAdded[];
  messagesDeleted: GmailHistoryMessageDeleted[];
  labelsAdded: GmailHistoryLabelChange[];
  labelsRemoved: GmailHistoryLabelChange[];
}

export interface GmailHistoryListResult {
  history: GmailHistoryRecord[];
  nextPageToken: string | null;
  /** Mailbox current history id. Advance `syncCursor` to this only after every page is durable. */
  historyId: string;
}

export interface GmailWatchResult {
  /** Current mailbox history id. Never copy this onto `syncCursor`. */
  historyId: string;
  expiration: Date;
}
