import {
  GoogleApiError,
  decryptToken,
  encryptToken,
  hasGmailReadonly,
  notFound,
  type Logger,
  type TokenKeyring,
} from '@peepo/core';
import { Prisma, type Db } from '@peepo/db';
import type { MailboxConnectionView, MailboxSummary } from '@peepo/shared';
import type { GoogleClient, OAuthTokenSet } from '../google/client.ts';
import { OAuthFlowError } from '../auth/flow-error.ts';

/** v1 product limit. The database unique key on (userId, provider) enforces it under concurrency. */
export const MAX_MAILBOXES_PER_USER = 1;

const REFRESH_SKEW_MS = 60_000;

export interface MailboxDeps {
  db: Db;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
}

export async function listMailboxes(db: Db, userId: string): Promise<MailboxConnectionView[]> {
  const rows = await db.mailboxConnection.findMany({
    where: { userId },
    orderBy: { connectedAt: 'asc' },
    select: publicColumns,
  });
  return rows.map(toView);
}

export async function getMailbox(
  db: Db,
  userId: string,
  id: string,
): Promise<MailboxConnectionView> {
  const row = await db.mailboxConnection.findFirst({
    where: { id, userId },
    select: publicColumns,
  });
  if (row === null) throw notFound();
  return toView(row);
}

export function summariesOf(rows: MailboxConnectionView[]): MailboxSummary[] {
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    status: row.status,
    emailAddress: row.emailAddress,
    lastSyncedAt: row.lastSyncedAt,
  }));
}

/**
 * Stores a Gmail consent on the user's single mailbox row.
 * A refresh token is required the first time. A later consent may omit one; the stored one is kept.
 */
export async function connectGmail(
  deps: MailboxDeps,
  userId: string,
  tokens: OAuthTokenSet,
): Promise<void> {
  if (!hasGmailReadonly(tokens.scopes)) {
    if (tokens.refreshToken) await deps.google.revoke(tokens.refreshToken);
    else await deps.google.revoke(tokens.accessToken);
    throw new OAuthFlowError('denied');
  }
  const profile = await deps.google.gmailProfile(tokens.accessToken);
  const existing = await deps.db.mailboxConnection.findUnique({
    where: { userId_provider: { userId, provider: 'GMAIL' } },
  });
  const others = await deps.db.mailboxConnection.count({
    where: { userId, provider: 'GMAIL', ...(existing ? { id: { not: existing.id } } : {}) },
  });
  if (others >= MAX_MAILBOXES_PER_USER) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('in_use');
  }
  if (
    existing &&
    existing.emailAddress !== profile.emailAddress &&
    existing.status !== 'DISCONNECTED'
  ) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('switch');
  }
  const taken = await deps.db.mailboxConnection.findUnique({
    where: { provider_emailAddress: { provider: 'GMAIL', emailAddress: profile.emailAddress } },
  });
  if (taken && taken.userId !== userId) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('in_use');
  }

  const refreshPlain = tokens.refreshToken ?? decryptRefresh(existing, deps.tokenKeys);
  if (refreshPlain === null) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('unavailable');
  }

  const now = deps.now();
  let createdId: string | undefined;
  try {
    const row =
      existing ??
      (await deps.db.mailboxConnection.create({
        data: {
          userId,
          provider: 'GMAIL',
          emailAddress: profile.emailAddress,
          status: 'ACTIVE',
          scopes: tokens.scopes,
        },
      }));
    if (!existing) createdId = row.id;
    const access = encryptToken(tokens.accessToken, row.id, deps.tokenKeys);
    const refresh = encryptToken(refreshPlain, row.id, deps.tokenKeys);
    await deps.db.mailboxConnection.update({
      where: { id: row.id },
      data: {
        emailAddress: profile.emailAddress,
        status: 'ACTIVE',
        scopes: tokens.scopes,
        accessTokenEnc: asBytes(access.ciphertext),
        refreshTokenEnc: asBytes(refresh.ciphertext),
        accessTokenExpiresAt: tokens.expiresAt,
        tokenKeyVersion: access.keyVersion,
        lastErrorCode: null,
        disconnectedAt: null,
        connectedAt:
          existing === null || existing.status === 'DISCONNECTED' ? now : existing.connectedAt,
      },
    });
  } catch (err) {
    if (createdId !== undefined) {
      await deps.db.mailboxConnection.delete({ where: { id: createdId } }).catch(() => undefined);
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      await revokeGrant(deps.google, tokens);
      throw new OAuthFlowError('in_use');
    }
    throw err;
  }
}

/** Returns a usable access token, refreshing it when it is missing or about to expire. */
export async function accessTokenForMailbox(
  deps: MailboxDeps,
  userId: string,
  mailboxId: string,
): Promise<string> {
  const row = await deps.db.mailboxConnection.findFirst({ where: { id: mailboxId, userId } });
  if (row === null || row.status === 'DISCONNECTED') throw notFound();
  if (row.status === 'REAUTH_REQUIRED') throw new MailboxReauthError(row.id);
  const fresh =
    row.accessTokenEnc !== null &&
    row.accessTokenExpiresAt !== null &&
    row.accessTokenExpiresAt.getTime() - deps.now().getTime() > REFRESH_SKEW_MS;
  if (fresh && row.accessTokenEnc) {
    try {
      return decryptToken(
        Buffer.from(row.accessTokenEnc),
        row.tokenKeyVersion,
        row.id,
        deps.tokenKeys,
      );
    } catch {
      // The stored access token is unreadable. Fall through and try the refresh token.
    }
  }
  if (row.refreshTokenEnc === null) {
    await markReauth(deps, row.id, 'token_unreadable');
    throw new MailboxReauthError(row.id);
  }
  let refreshPlain: string;
  try {
    refreshPlain = decryptToken(
      Buffer.from(row.refreshTokenEnc),
      row.tokenKeyVersion,
      row.id,
      deps.tokenKeys,
    );
  } catch {
    await markReauth(deps, row.id, 'token_unreadable');
    throw new MailboxReauthError(row.id);
  }
  try {
    const tokens = await deps.google.refresh(refreshPlain);
    const access = encryptToken(tokens.accessToken, row.id, deps.tokenKeys);
    const refresh = encryptToken(tokens.refreshToken ?? refreshPlain, row.id, deps.tokenKeys);
    await deps.db.mailboxConnection.update({
      where: { id: row.id },
      data: {
        accessTokenEnc: asBytes(access.ciphertext),
        refreshTokenEnc: asBytes(refresh.ciphertext),
        accessTokenExpiresAt: tokens.expiresAt,
        tokenKeyVersion: access.keyVersion,
        lastErrorCode: null,
      },
    });
    return tokens.accessToken;
  } catch (err) {
    if (err instanceof GoogleApiError && err.kind === 'invalid_grant') {
      deps.logger.info({ mailboxId: row.id }, 'gmail authorization revoked');
      await markReauth(deps, row.id, 'invalid_grant');
      throw new MailboxReauthError(row.id);
    }
    throw err;
  }
}

export class MailboxReauthError extends Error {
  readonly mailboxId: string;
  constructor(mailboxId: string) {
    super('Mailbox needs reconnecting');
    this.name = 'MailboxReauthError';
    this.mailboxId = mailboxId;
  }
}

/** Revokes the grant at Google when possible, then deletes the tokens locally. */
export async function disconnectMailbox(
  deps: MailboxDeps,
  userId: string,
  id: string,
): Promise<void> {
  const row = await deps.db.mailboxConnection.findFirst({ where: { id, userId } });
  if (row === null) throw notFound();
  const refresh = decryptRefresh(row, deps.tokenKeys);
  if (refresh) await deps.google.revoke(refresh);
  await deps.db.mailboxConnection.update({
    where: { id: row.id },
    data: {
      status: 'DISCONNECTED',
      accessTokenEnc: null,
      refreshTokenEnc: null,
      accessTokenExpiresAt: null,
      disconnectedAt: deps.now(),
      lastErrorCode: null,
      scopes: [],
    },
  });
}

function asBytes(value: Buffer): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy;
}

function decryptRefresh(
  row: { id: string; tokenKeyVersion: number; refreshTokenEnc: Uint8Array | null } | null,
  keys: TokenKeyring,
): string | null {
  if (row?.refreshTokenEnc == null) return null;
  try {
    return decryptToken(Buffer.from(row.refreshTokenEnc), row.tokenKeyVersion, row.id, keys);
  } catch {
    return null;
  }
}

async function revokeGrant(google: GoogleClient, tokens: OAuthTokenSet): Promise<void> {
  await google.revoke(tokens.refreshToken ?? tokens.accessToken);
}

async function markReauth(
  deps: MailboxDeps,
  id: string,
  code: 'invalid_grant' | 'token_unreadable',
): Promise<void> {
  await deps.db.mailboxConnection.update({
    where: { id },
    data: {
      status: 'REAUTH_REQUIRED',
      accessTokenEnc: null,
      refreshTokenEnc: null,
      accessTokenExpiresAt: null,
      lastErrorCode: code,
    },
  });
}

const publicColumns = {
  id: true,
  provider: true,
  emailAddress: true,
  status: true,
  scopes: true,
  connectedAt: true,
  disconnectedAt: true,
  lastSyncedAt: true,
  subscriptionExpiresAt: true,
  backfillDays: true,
  backfillFrom: true,
  backfillCompletedAt: true,
} as const;

type PublicRow = {
  id: string;
  provider: MailboxConnectionView['provider'];
  emailAddress: string;
  status: MailboxConnectionView['status'];
  scopes: string[];
  connectedAt: Date;
  disconnectedAt: Date | null;
  lastSyncedAt: Date | null;
  subscriptionExpiresAt: Date | null;
  backfillDays: number | null;
  backfillFrom: Date | null;
  backfillCompletedAt: Date | null;
};

function toView(row: PublicRow): MailboxConnectionView {
  return {
    id: row.id,
    provider: row.provider,
    emailAddress: row.emailAddress,
    status: row.status,
    scopes: row.scopes,
    connectedAt: row.connectedAt.toISOString(),
    disconnectedAt: row.disconnectedAt?.toISOString() ?? null,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    subscriptionExpiresAt: row.subscriptionExpiresAt?.toISOString() ?? null,
    backfill: {
      days: row.backfillDays,
      from: row.backfillFrom?.toISOString() ?? null,
      completedAt: row.backfillCompletedAt?.toISOString() ?? null,
    },
  };
}
