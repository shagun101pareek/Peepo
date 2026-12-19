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
