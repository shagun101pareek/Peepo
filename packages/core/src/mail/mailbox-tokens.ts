import { GoogleApiError } from './google-error.ts';
import type { GoogleClient } from './gmail/client.ts';
import { decryptToken, encryptToken, type TokenKeyring } from '../crypto/tokens.ts';
import { notFound } from '../config/errors.ts';
import type { Logger } from '../config/logger.ts';

const REFRESH_SKEW_MS = 60_000;

export type MailboxStatusValue = 'ACTIVE' | 'REAUTH_REQUIRED' | 'DISCONNECTED' | 'ERROR';

/** Narrow row shape so @peepo/core does not depend on Prisma / @peepo/db. */
export interface MailboxTokenRow {
  id: string;
  userId: string;
  status: MailboxStatusValue;
  accessTokenEnc: Uint8Array | null;
  refreshTokenEnc: Uint8Array | null;
  accessTokenExpiresAt: Date | null;
  tokenKeyVersion: number;
}

export interface MailboxTokenStore {
  findByUserAndId(userId: string, mailboxId: string): Promise<MailboxTokenRow | null>;
  findById(mailboxId: string): Promise<MailboxTokenRow | null>;
  updateTokens(
    id: string,
    data: {
      accessTokenEnc: Uint8Array;
      refreshTokenEnc: Uint8Array;
      accessTokenExpiresAt: Date | null;
      tokenKeyVersion: number;
      lastErrorCode: null;
    },
  ): Promise<void>;
  markReauth(id: string, code: 'invalid_grant' | 'token_unreadable'): Promise<void>;
}

export interface MailboxTokenDeps {
  store: MailboxTokenStore;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
}

/** Returns a usable access token, refreshing it when it is missing or about to expire. */
export async function accessTokenForMailbox(
  deps: MailboxTokenDeps,
  userId: string,
  mailboxId: string,
): Promise<string> {
  const row = await deps.store.findByUserAndId(userId, mailboxId);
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
    await deps.store.markReauth(row.id, 'token_unreadable');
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
    await deps.store.markReauth(row.id, 'token_unreadable');
    throw new MailboxReauthError(row.id);
  }
  try {
    const tokens = await deps.google.refresh(refreshPlain);
    const access = encryptToken(tokens.accessToken, row.id, deps.tokenKeys);
    const refresh = encryptToken(tokens.refreshToken ?? refreshPlain, row.id, deps.tokenKeys);
    await deps.store.updateTokens(row.id, {
      accessTokenEnc: asBytes(access.ciphertext),
      refreshTokenEnc: asBytes(refresh.ciphertext),
      accessTokenExpiresAt: tokens.expiresAt,
      tokenKeyVersion: access.keyVersion,
      lastErrorCode: null,
    });
    return tokens.accessToken;
  } catch (err) {
    if (err instanceof GoogleApiError && err.kind === 'invalid_grant') {
      deps.logger.info({ mailboxId: row.id }, 'gmail authorization revoked');
      await deps.store.markReauth(row.id, 'invalid_grant');
      throw new MailboxReauthError(row.id);
    }
    throw err;
  }
}

/** Worker path: resolve a token by mailbox id alone (jobs are already scoped). */
export async function accessTokenForMailboxId(
  deps: MailboxTokenDeps,
  mailboxId: string,
): Promise<string> {
  const row = await deps.store.findById(mailboxId);
  if (row === null || row.status === 'DISCONNECTED') throw notFound();
  return accessTokenForMailbox(deps, row.userId, mailboxId);
}

export class MailboxReauthError extends Error {
  readonly mailboxId: string;
  constructor(mailboxId: string) {
    super('Mailbox needs reconnecting');
    this.name = 'MailboxReauthError';
    this.mailboxId = mailboxId;
  }
}

export function asBytes(value: Buffer): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy;
}

/** Prisma-backed store used by api and worker. */
export function createPrismaMailboxTokenStore(db: {
  mailboxConnection: {
    findFirst(args: {
      where: { id: string; userId: string };
    }): Promise<MailboxTokenRow | null>;
    findUnique(args: { where: { id: string } }): Promise<MailboxTokenRow | null>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  };
}): MailboxTokenStore {
  return {
    findByUserAndId(userId, mailboxId) {
      return db.mailboxConnection.findFirst({
        where: { id: mailboxId, userId },
      });
    },
    findById(mailboxId) {
      return db.mailboxConnection.findUnique({
        where: { id: mailboxId },
      });
    },
    async updateTokens(id, data) {
      await db.mailboxConnection.update({ where: { id }, data });
    },
    async markReauth(id, code) {
      await db.mailboxConnection.update({
        where: { id },
        data: {
          status: 'REAUTH_REQUIRED',
          accessTokenEnc: null,
          refreshTokenEnc: null,
          accessTokenExpiresAt: null,
          lastErrorCode: code,
          syncState: 'IDLE',
          syncLeaseUntil: null,
        },
      });
    },
  };
}
