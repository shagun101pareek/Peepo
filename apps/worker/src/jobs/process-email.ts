import { UnrecoverableError, type Job } from 'bullmq';
import {
  GoogleApiError,
  MailboxReauthError,
  QUEUES,
  accessTokenForMailboxId,
  createPrismaMailboxTokenStore,
  hasExcludedLabel,
  parseAddressHeader,
  prefilterIgnoreReason,
  type GoogleClient,
  type Logger,
  type MailboxTokenDeps,
  type TokenKeyring,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import { parsePayload } from '../queues.ts';

export interface ProcessEmailDeps {
  db: Db;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
}

function asTokenDeps(deps: ProcessEmailDeps): MailboxTokenDeps {
  return {
    store: createPrismaMailboxTokenStore(deps.db),
    google: deps.google,
    tokenKeys: deps.tokenKeys,
    logger: deps.logger,
    now: deps.now,
  };
}

export function emailProcessProcessor(deps: ProcessEmailDeps) {
  return async (job: Job) => {
    const payload = parsePayload(QUEUES.emailProcess.payload, job);
    await runProcessEmail(deps, payload.emailMessageId);
  };
}

export async function runProcessEmail(
  deps: ProcessEmailDeps,
  emailMessageId: string,
): Promise<void> {
  const row = await deps.db.emailMessage.findUnique({ where: { id: emailMessageId } });
  if (row === null) return;
  if (row.status === 'IGNORED' || row.status === 'PROCESSED' || row.status === 'NEEDS_REVIEW') {
    return;
  }
  // Metadata already filled (idempotent replay).
  if (row.subject !== null || row.fromAddress !== null || row.snippet !== null) {
    return;
  }

  const mailbox = await deps.db.mailboxConnection.findUnique({ where: { id: row.mailboxId } });
  if (mailbox === null || mailbox.status !== 'ACTIVE') return;

  await deps.db.emailMessage.update({
    where: { id: row.id },
    data: { attempts: { increment: 1 } },
  });

  try {
    const accessToken = await accessTokenForMailboxId(asTokenDeps(deps), mailbox.id);
    const meta = await deps.google.getMessageMetadata(accessToken, row.providerMessageId);

    if (hasExcludedLabel(meta.labelIds)) {
      await markIgnored(deps.db, row.id, 'excluded_label');
      return;
    }

    const from = parseAddressHeader(meta.headers.from);
    const to = parseAddressHeader(meta.headers.to);
    const ignore = prefilterIgnoreReason({
      mailboxEmail: mailbox.emailAddress,
      fromAddress: from.email,
      autoSubmitted: meta.headers.autoSubmitted,
    });
    if (ignore !== null) {
      await markIgnored(deps.db, row.id, ignore);
      return;
    }

    await deps.db.emailMessage.update({
      where: { id: row.id },
      data: {
        status: 'PENDING',
        receivedAt: meta.internalDate,
        fromAddress: from.email,
        fromName: from.name,
        toAddress: to.email,
        subject: meta.headers.subject,
        snippet: meta.snippet,
        lastErrorCode: null,
      },
    });
  } catch (err) {
    if (err instanceof MailboxReauthError) {
      throw new UnrecoverableError('mailbox reauth required');
    }
    if (err instanceof GoogleApiError && err.kind === 'not_found') {
      await markIgnored(deps.db, row.id, 'message_not_found');
      return;
    }
    if (err instanceof GoogleApiError && err.kind === 'invalid_grant') {
      throw new UnrecoverableError('gmail invalid_grant');
    }
    if (err instanceof GoogleApiError && err.kind === 'permanent') {
      await deps.db.emailMessage.update({
        where: { id: row.id },
        data: { status: 'FAILED', lastErrorCode: 'gmail_permanent' },
      });
      throw new UnrecoverableError('gmail permanent');
    }
    throw err;
  }
}

async function markIgnored(db: Db, id: string, code: string): Promise<void> {
  await db.emailMessage.update({
    where: { id },
    data: {
      status: 'IGNORED',
      lastErrorCode: code,
      fromAddress: null,
      fromName: null,
      toAddress: null,
      subject: null,
      snippet: null,
      processedAt: new Date(),
    },
  });
}

export type { Logger };
